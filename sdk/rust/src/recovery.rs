use std::io::{BufReader, Write};
use std::net::{SocketAddr, TcpStream};
use std::time::Duration;

use crate::Error;
use crate::wire::{
    self, AccountSnapshotOrder, EventFrame, MarketDefinition, MarketStatus, PrivateEventFrame,
    RecoveryCursor, RecoveryMessage as Message, RecoveryOperation as Operation, SnapshotOrder,
};

/// Blocking client for a node's TCP recovery endpoint. Each request opens
/// its own connection. Any node in the cluster can serve its committed prefix.
#[derive(Debug, Clone, Copy)]
pub struct RecoveryClient {
    endpoint: SocketAddr,
    venue_id: u32,
    timeout: Duration,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MarketSnapshot {
    pub wal_sequence: u64,
    pub market_id: u16,
    pub status: MarketStatus,
    pub bids: Vec<SnapshotOrder>,
    pub asks: Vec<SnapshotOrder>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MarketCatalog {
    pub wal_sequence: u64,
    pub markets: Vec<(MarketDefinition, MarketStatus)>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AccountSnapshot {
    pub wal_sequence: u64,
    pub account_id: u64,
    pub open_orders: Vec<AccountSnapshotOrder>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ReplayPage<E> {
    /// Last record scanned, including records that emitted no events.
    pub through: u64,
    /// The serving node's local commit watermark when it read the page.
    pub committed_through: u64,
    pub events: Vec<E>,
}

impl<E> ReplayPage<E> {
    /// Resume here even if this page contained no events.
    pub fn next_cursor(&self) -> RecoveryCursor {
        RecoveryCursor::after_record(self.through)
    }
}

impl RecoveryClient {
    /// Sets the connect and socket I/O timeouts for recovery exchanges.
    pub fn new(endpoint: SocketAddr, venue_id: u32, timeout: Duration) -> Self {
        Self {
            endpoint,
            venue_id,
            timeout,
        }
    }

    /// Requests the market's full L3 book. Pass zero for any committed snapshot.
    pub fn market_snapshot(
        &self,
        market_id: u16,
        min_sequence: u64,
    ) -> Result<MarketSnapshot, Error> {
        let (header, mut input) = self.request(Operation::MarketSnapshot {
            market_id,
            min_sequence,
        })?;
        let Message::MarketSnapshot {
            wal_sequence,
            market_id: returned_market,
            status,
            bid_count,
            ask_count,
        } = header
        else {
            return Err(Error::InvalidRecovery("expected a market snapshot"));
        };
        if returned_market != market_id || !valid_snapshot_sequence(wal_sequence, min_sequence) {
            return Err(Error::InvalidRecovery(
                "unexpected market snapshot identity or sequence",
            ));
        }
        let mut read_side = |count| {
            input.read_items(count, |message| match message {
                Message::MarketSnapshotOrder(order) => Some(order),
                _ => None,
            })
        };
        let bids = read_side(bid_count)?;
        let asks = read_side(ask_count)?;
        Ok(MarketSnapshot {
            wal_sequence,
            market_id,
            status,
            bids,
            asks,
        })
    }

    pub fn market_catalog(&self, min_sequence: u64) -> Result<MarketCatalog, Error> {
        let (header, mut input) = self.request(Operation::MarketCatalog { min_sequence })?;
        let Message::MarketCatalog {
            wal_sequence,
            market_count,
        } = header
        else {
            return Err(Error::InvalidRecovery("expected a market catalog"));
        };
        if !valid_snapshot_sequence(wal_sequence, min_sequence) {
            return Err(Error::InvalidRecovery("unexpected market catalog sequence"));
        }
        let markets = input.read_items(market_count, |message| match message {
            Message::MarketCatalogEntry { definition, status } => Some((definition, status)),
            _ => None,
        })?;
        Ok(MarketCatalog {
            wal_sequence,
            markets,
        })
    }

    /// Requests open orders for one account. Requires the private recovery grant.
    pub fn account_snapshot(
        &self,
        account_id: u64,
        min_sequence: u64,
    ) -> Result<AccountSnapshot, Error> {
        let (header, mut input) = self.request(Operation::AccountSnapshot {
            account_id,
            min_sequence,
        })?;
        let Message::AccountSnapshot {
            wal_sequence,
            account_id: returned_account,
            order_count,
        } = header
        else {
            return Err(Error::InvalidRecovery("expected an account snapshot"));
        };
        if returned_account != account_id || !valid_snapshot_sequence(wal_sequence, min_sequence) {
            return Err(Error::InvalidRecovery(
                "unexpected account snapshot identity or sequence",
            ));
        }
        let open_orders = input.read_items(order_count, |message| match message {
            Message::AccountSnapshotOrder(order) => Some(order),
            _ => None,
        })?;
        Ok(AccountSnapshot {
            wal_sequence,
            account_id,
            open_orders,
        })
    }

    /// Reads a bounded page of committed public events.
    pub fn replay_public(
        &self,
        after: RecoveryCursor,
        max_records: u16,
    ) -> Result<ReplayPage<EventFrame>, Error> {
        self.replay(
            Operation::PublicReplay { after, max_records },
            after,
            max_records,
            wire::decode_event,
            |f| {
                (
                    f.stream_epoch,
                    f.packet_sequence,
                    f.wal_sequence,
                    f.event_index,
                )
            },
        )
    }

    /// Reads a bounded page of committed private events. Use a completed
    /// record cursor when projecting all events from each record atomically.
    pub fn replay_private(
        &self,
        after: RecoveryCursor,
        max_records: u16,
    ) -> Result<ReplayPage<PrivateEventFrame>, Error> {
        self.replay(
            Operation::PrivateReplay { after, max_records },
            after,
            max_records,
            wire::decode_private_event,
            |f| {
                (
                    f.stream_epoch,
                    f.packet_sequence,
                    f.wal_sequence,
                    f.event_index,
                )
            },
        )
    }

    fn replay<E>(
        &self,
        operation: Operation,
        after: RecoveryCursor,
        max_records: u16,
        decode: fn(&[u8]) -> Result<E, wire::CodecError>,
        coordinates: impl Fn(&E) -> (u64, u64, u64, u32),
    ) -> Result<ReplayPage<E>, Error> {
        let (header, mut input) = self.request(operation)?;
        let Message::ReplayPage {
            through,
            committed_through,
            event_count,
        } = header
        else {
            return Err(Error::InvalidRecovery("expected a replay page"));
        };
        let start = after
            .wal_sequence
            .saturating_sub(u64::from(after.event_index != u32::MAX));
        if committed_through == 0
            || after.wal_sequence > committed_through
            || through
                != start
                    .saturating_add(u64::from(max_records))
                    .min(committed_through)
            || event_count > wire::MAX_REPLAY_EVENTS
        {
            return Err(Error::InvalidRecovery("invalid replay page range or count"));
        }
        let mut events = Vec::new();
        let mut previous = (after.wal_sequence, after.event_index);
        for _ in 0..event_count {
            let frame = decode(input.read_frame()?)?;
            let (epoch, packet, sequence, index) = coordinates(&frame);
            if epoch != 0 || packet != 0 || sequence > through || (sequence, index) <= previous {
                return Err(Error::InvalidRecovery("invalid replay event coordinates"));
            }
            previous = (sequence, index);
            events.push(frame);
        }
        Ok(ReplayPage {
            through,
            committed_through,
            events,
        })
    }

    fn request(&self, operation: Operation) -> Result<(Message, Reply), Error> {
        let request = wire::RecoveryRequest {
            venue_id: self.venue_id,
            operation,
        };
        let mut frame = [0; wire::MAX_DATAGRAM_LEN];
        let len = wire::encode_recovery_request(&request, &mut frame)?;
        let mut stream = TcpStream::connect_timeout(&self.endpoint, self.timeout)?;
        stream.set_read_timeout(Some(self.timeout))?;
        stream.set_write_timeout(Some(self.timeout))?;
        stream.write_all(&frame[..len])?;

        let mut reply = Reply {
            input: BufReader::new(stream),
            frame,
        };
        match reply.read_message()? {
            Message::Error { code, watermark } => Err(Error::RecoveryRefused { code, watermark }),
            message => Ok((message, reply)),
        }
    }
}

struct Reply {
    input: BufReader<TcpStream>,
    frame: [u8; wire::MAX_DATAGRAM_LEN],
}

impl Reply {
    fn read_frame(&mut self) -> Result<&[u8], Error> {
        Ok(wire::read_recovery_frame(&mut self.input, &mut self.frame)?)
    }

    fn read_message(&mut self) -> Result<Message, Error> {
        Ok(wire::decode_recovery_message(self.read_frame()?)?)
    }

    fn read_items<T>(
        &mut self,
        count: u32,
        item: impl Fn(Message) -> Option<T>,
    ) -> Result<Vec<T>, Error> {
        let mut items = Vec::new();
        for _ in 0..count {
            items.push(
                item(self.read_message()?)
                    .ok_or(Error::InvalidRecovery("unexpected snapshot row"))?,
            );
        }
        Ok(items)
    }
}

fn valid_snapshot_sequence(sequence: u64, minimum: u64) -> bool {
    sequence != 0 && sequence >= minimum
}
