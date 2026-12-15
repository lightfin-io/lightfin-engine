use std::io::{self, BufWriter, Write};
use std::net::{SocketAddr, TcpListener, TcpStream};
use std::num::NonZeroU64;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::thread::{self, JoinHandle};
use std::time::Duration;

use engine::{
    AccountId, CommittedLog, CommittedSnapshots, Engine, GatewayPermission, MarketId, ReadError,
    SnapshotReadError, VenueId,
};
use lightfin_protocol::{self as wire, RecoveryErrorCode as Code, RecoveryMessage as Message};
use lightfin_transport::{
    GatewayAccess, ReplayError, market_definition, replay_private_batch, replay_public_batch,
    wire_market_status,
};

const MAX_CONNECTIONS: usize = 8;
const IO_TIMEOUT: Duration = Duration::from_secs(10);
const ACCEPT_IDLE: Duration = Duration::from_millis(5);

pub(super) struct Server {
    stop: Arc<AtomicBool>,
    listener: Option<JoinHandle<()>>,
}

impl Server {
    pub(super) fn start(bind: SocketAddr, engine: &Engine) -> io::Result<Self> {
        let listener = TcpListener::bind(bind)?;
        listener.set_nonblocking(true)?;
        let bound = listener.local_addr()?;
        let state = Arc::new(Service {
            access: GatewayAccess::new(&engine.venue().gateways),
            log: engine.committed_log(),
            snapshots: Mutex::new(engine.committed_snapshots()),
        });
        let stop = Arc::new(AtomicBool::new(false));
        let stopped = stop.clone();
        let listener = thread::Builder::new()
            .name("recovery-listener".into())
            .spawn(move || {
                while !stopped.load(Ordering::Relaxed) {
                    // The listener owns one reference and each request owns one.
                    if Arc::strong_count(&state) > MAX_CONNECTIONS {
                        thread::park_timeout(ACCEPT_IDLE);
                        continue;
                    }
                    match listener.accept() {
                        Ok((stream, peer)) => {
                            let state = state.clone();
                            if let Err(error) = thread::Builder::new()
                                .name("recovery-request".into())
                                .spawn(move || {
                                    if let Err(error) = state.respond(stream, peer) {
                                        tracing::debug!(%peer, %error, "recovery request ended");
                                    }
                                })
                            {
                                tracing::warn!(%error, "starting recovery request");
                            }
                        }
                        Err(error) if error.kind() == io::ErrorKind::WouldBlock => {
                            thread::park_timeout(ACCEPT_IDLE);
                        }
                        Err(error) => {
                            tracing::warn!(%error, "accepting recovery connection");
                            thread::park_timeout(Duration::from_secs(1));
                        }
                    }
                }
            })?;
        tracing::info!(%bound, "recovery plane ready");
        Ok(Self {
            stop,
            listener: Some(listener),
        })
    }
}

impl Drop for Server {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::Relaxed);
        if let Some(listener) = self.listener.take() {
            listener.thread().unpark();
            let _ = listener.join();
        }
    }
}

struct Service {
    access: GatewayAccess,
    log: CommittedLog,
    snapshots: Mutex<CommittedSnapshots>,
}

impl Service {
    fn respond(&self, mut stream: TcpStream, peer: SocketAddr) -> anyhow::Result<()> {
        use wire::RecoveryOperation::*;

        stream.set_nonblocking(false)?;
        stream.set_read_timeout(Some(IO_TIMEOUT))?;
        stream.set_write_timeout(Some(IO_TIMEOUT))?;
        let mut frame = [0; wire::MAX_DATAGRAM_LEN];
        let request =
            wire::decode_recovery_request(wire::read_recovery_frame(&mut stream, &mut frame)?);
        let mut output = BufWriter::with_capacity(64 * 1024, stream);
        let result = match request {
            Err(_) => Err(AnswerError::refused(Code::InvalidRequest)),
            Ok(request) => {
                let permission = match request.operation {
                    AccountSnapshot { .. } | PrivateReplay { .. } => {
                        GatewayPermission::PrivateRecovery
                    }
                    _ => GatewayPermission::PublicRecovery,
                };
                if !self
                    .access
                    .allows(VenueId(request.venue_id), peer.ip(), permission)
                {
                    Err(AnswerError::refused(Code::Unauthorized))
                } else if self.log.failed() || self.log.commit_sequence() == 0 {
                    Err(AnswerError::refused(Code::Unavailable))
                } else {
                    self.answer(request.operation, &mut output)
                }
            }
        };
        match result {
            Ok(()) => {}
            Err(AnswerError::Fault(fault)) => send(
                &mut output,
                Message::Error {
                    code: fault.code,
                    watermark: fault.watermark,
                },
            )?,
            Err(AnswerError::Write(error)) => return Err(error.into()),
        }
        output.flush()?;
        Ok(())
    }

    fn answer(
        &self,
        operation: wire::RecoveryOperation,
        output: &mut impl Write,
    ) -> Result<(), AnswerError> {
        use wire::RecoveryOperation::*;

        match operation {
            MarketSnapshot {
                market_id,
                min_sequence,
            } => {
                let snapshot = self
                    .snapshot_reader()?
                    .read(min_sequence)?
                    .market(MarketId(market_id))
                    .map_err(|error| match error {
                        ReadError::UnknownMarket(_) => AnswerError::refused(Code::UnknownMarket),
                        _ => AnswerError::refused(Code::Unavailable),
                    })?;
                let bid_count = count(snapshot.bids.len())?;
                let ask_count = count(snapshot.asks.len())?;
                send(
                    output,
                    Message::MarketSnapshot {
                        wal_sequence: snapshot.wal_sequence,
                        market_id,
                        status: wire_market_status(snapshot.status),
                        bid_count,
                        ask_count,
                    },
                )?;
                for order in snapshot.bids.into_iter().chain(snapshot.asks) {
                    send(
                        output,
                        Message::MarketSnapshotOrder(wire::SnapshotOrder {
                            order_venue_id: order.order_id.venue.0,
                            order_sequence: order.order_id.sequence,
                            price: order.price,
                            quantity: order.quantity,
                        }),
                    )?;
                }
            }
            MarketCatalog { min_sequence } => {
                let (wal_sequence, markets) = self.snapshot_reader()?.read(min_sequence)?.catalog();
                let entries = markets
                    .iter()
                    .map(|(market, status)| {
                        Ok(Message::MarketCatalogEntry {
                            definition: market_definition(market)?,
                            status: wire_market_status(*status),
                        })
                    })
                    .collect::<Result<Vec<_>, wire::CodecError>>()
                    .map_err(|error| unavailable(&error))?;
                send(
                    output,
                    Message::MarketCatalog {
                        wal_sequence,
                        market_count: count(entries.len())?,
                    },
                )?;
                for entry in entries {
                    send(output, entry)?;
                }
            }
            AccountSnapshot {
                account_id,
                min_sequence,
            } => {
                let snapshot = self
                    .snapshot_reader()?
                    .read(min_sequence)?
                    .account(AccountId(account_id));
                send(
                    output,
                    Message::AccountSnapshot {
                        wal_sequence: snapshot.wal_sequence,
                        account_id,
                        order_count: count(snapshot.open_orders.len())?,
                    },
                )?;
                for order in snapshot.open_orders {
                    send(
                        output,
                        Message::AccountSnapshotOrder(wire::AccountSnapshotOrder {
                            order: wire::SnapshotOrder {
                                order_venue_id: order.order_id.venue.0,
                                order_sequence: order.order_id.sequence,
                                price: order.price,
                                quantity: order.quantity,
                            },
                            market_id: order.market_id.0,
                            side: match order.side {
                                engine::Side::Buy => wire::Side::Buy,
                                engine::Side::Sell => wire::Side::Sell,
                            },
                            priority_sequence: order.priority_sequence,
                        }),
                    )?;
                }
            }
            PublicReplay { after, max_records } | PrivateReplay { after, max_records } => {
                let limit =
                    NonZeroU64::new(u64::from(max_records)).expect("validated replay limit");
                let mut events = Vec::new();
                let mut frame = [0; wire::MAX_DATAGRAM_LEN];
                let mut encoded = Ok(());
                let page = if matches!(operation, PublicReplay { .. }) {
                    replay_public_batch(&self.log, after, limit, |event| {
                        encoded = encoded.and_then(|()| {
                            let len = wire::encode_event(
                                &wire::EventFrame {
                                    stream_epoch: 0,
                                    packet_sequence: 0,
                                    wal_sequence: event.wal_sequence,
                                    event_index: event.event_index,
                                    event: event.event,
                                },
                                &mut frame,
                            )?;
                            events.extend_from_slice(&frame[..len]);
                            Ok(())
                        });
                    })
                } else {
                    replay_private_batch(&self.log, after, limit, |event| {
                        encoded = encoded.and_then(|()| {
                            let len = wire::encode_private_event(
                                &wire::PrivateEventFrame {
                                    stream_epoch: 0,
                                    packet_sequence: 0,
                                    wal_sequence: event.wal_sequence,
                                    event_index: event.event_index,
                                    event_count: event.event_count,
                                    event: event.event,
                                },
                                &mut frame,
                            )?;
                            events.extend_from_slice(&frame[..len]);
                            Ok(())
                        });
                    })
                }
                .map_err(|error| match error {
                    ReplayError::CursorAhead {
                        committed_through, ..
                    } => AnswerError::Fault(Fault {
                        code: Code::CursorAhead,
                        watermark: committed_through,
                    }),
                    ReplayError::CursorUnavailable {
                        first_available, ..
                    } => AnswerError::Fault(Fault {
                        code: Code::CursorExpired,
                        watermark: first_available,
                    }),
                    ReplayError::SnapshotAhead => AnswerError::refused(Code::Unavailable),
                    error => unavailable(&error),
                })?;
                encoded.map_err(|error: wire::CodecError| unavailable(&error))?;
                if self.log.failed() {
                    return Err(AnswerError::refused(Code::Unavailable));
                }
                send(
                    output,
                    Message::ReplayPage {
                        through: page.through,
                        committed_through: page.committed_through,
                        event_count: count(page.result.events_visited)?,
                    },
                )?;
                output.write_all(&events)?;
            }
        }
        Ok(())
    }

    fn snapshot_reader(
        &self,
    ) -> Result<std::sync::MutexGuard<'_, CommittedSnapshots>, AnswerError> {
        self.snapshots
            .try_lock()
            .map_err(|_| AnswerError::refused(Code::Unavailable))
    }
}

struct Fault {
    code: Code,
    watermark: u64,
}

enum AnswerError {
    Fault(Fault),
    Write(io::Error),
}

impl AnswerError {
    fn refused(code: Code) -> Self {
        Self::Fault(Fault { code, watermark: 0 })
    }
}

impl From<io::Error> for AnswerError {
    fn from(error: io::Error) -> Self {
        Self::Write(error)
    }
}

impl From<SnapshotReadError> for AnswerError {
    fn from(error: SnapshotReadError) -> Self {
        match error {
            SnapshotReadError::Ahead { committed_through } => Self::Fault(Fault {
                code: Code::CursorAhead,
                watermark: committed_through,
            }),
            SnapshotReadError::Unavailable => AnswerError::refused(Code::Unavailable),
            error => unavailable(&error),
        }
    }
}

fn unavailable(error: &dyn std::fmt::Display) -> AnswerError {
    tracing::warn!(%error, "reading recovery data");
    AnswerError::refused(Code::Unavailable)
}

fn count(value: usize) -> Result<u32, AnswerError> {
    u32::try_from(value).map_err(|error| unavailable(&error))
}

fn send(output: &mut impl Write, message: Message) -> io::Result<()> {
    let mut frame = [0; wire::MAX_DATAGRAM_LEN];
    let len = wire::encode_recovery_message(&message, &mut frame).map_err(io::Error::other)?;
    output.write_all(&frame[..len])
}
