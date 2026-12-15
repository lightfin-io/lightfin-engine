use std::io::{self, Read};

use super::*;

pub const MAX_REPLAY_RECORDS: u16 = 128;
// A command can visit up to 256 makers and emit one order outcome.
pub const MAX_REPLAY_EVENTS: u32 = MAX_REPLAY_RECORDS as u32 * 257;

/// Last applied event. An index of `u32::MAX` marks an entire record applied.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct RecoveryCursor {
    pub wal_sequence: u64,
    pub event_index: u32,
}

impl RecoveryCursor {
    pub const fn after_event(wal_sequence: u64, event_index: u32) -> Self {
        Self {
            wal_sequence,
            event_index,
        }
    }

    pub const fn after_record(wal_sequence: u64) -> Self {
        Self::after_event(wal_sequence, u32::MAX)
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct RecoveryRequest {
    pub venue_id: u32,
    pub operation: RecoveryOperation,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum RecoveryOperation {
    MarketSnapshot {
        market_id: u16,
        min_sequence: u64,
    },
    MarketCatalog {
        min_sequence: u64,
    },
    AccountSnapshot {
        account_id: u64,
        min_sequence: u64,
    },
    PublicReplay {
        after: RecoveryCursor,
        max_records: u16,
    },
    PrivateReplay {
        after: RecoveryCursor,
        max_records: u16,
    },
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[repr(u8)]
pub enum RecoveryErrorCode {
    InvalidRequest = 1,
    Unauthorized = 2,
    UnknownMarket = 3,
    CursorAhead = 4,
    CursorExpired = 5,
    Unavailable = 6,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct SnapshotOrder {
    pub order_venue_id: u32,
    pub order_sequence: u64,
    pub price: u64,
    pub quantity: u64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct AccountSnapshotOrder {
    pub order: SnapshotOrder,
    pub market_id: u16,
    pub side: Side,
    pub priority_sequence: u64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum RecoveryMessage {
    MarketSnapshot {
        wal_sequence: u64,
        market_id: u16,
        status: MarketStatus,
        bid_count: u32,
        ask_count: u32,
    },
    MarketCatalog {
        wal_sequence: u64,
        market_count: u32,
    },
    AccountSnapshot {
        wal_sequence: u64,
        account_id: u64,
        order_count: u32,
    },
    ReplayPage {
        through: u64,
        committed_through: u64,
        event_count: u32,
    },
    Error {
        code: RecoveryErrorCode,
        watermark: u64,
    },
    MarketSnapshotOrder(SnapshotOrder),
    MarketCatalogEntry {
        definition: MarketDefinition,
        status: MarketStatus,
    },
    AccountSnapshotOrder(AccountSnapshotOrder),
}

/// Reads one length-prefixed recovery frame from a TCP byte stream.
pub fn read_recovery_frame<'a>(
    input: &mut impl Read,
    frame: &'a mut [u8; MAX_DATAGRAM_LEN],
) -> io::Result<&'a [u8]> {
    input.read_exact(&mut frame[..LENGTH_PREFIX])?;
    let len = u32::from_le_bytes(frame[..LENGTH_PREFIX].try_into().unwrap()) as usize;
    if !(BODY_OFFSET..=frame.len()).contains(&len) {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            CodecError::InvalidLength,
        ));
    }
    input.read_exact(&mut frame[LENGTH_PREFIX..len])?;
    Ok(&frame[..len])
}

pub fn encode_recovery_request(
    request: &RecoveryRequest,
    output: &mut [u8],
) -> Result<usize, CodecError> {
    use sbe::recovery_operation::RecoveryOperation as Op;
    let (operation, subject_id, wal_sequence, event_index, max_records) = match request.operation {
        RecoveryOperation::MarketSnapshot {
            market_id,
            min_sequence,
        } => (Op::MarketSnapshot, u64::from(market_id), min_sequence, 0, 0),
        RecoveryOperation::MarketCatalog { min_sequence } => {
            (Op::MarketCatalog, 0, min_sequence, 0, 0)
        }
        RecoveryOperation::AccountSnapshot {
            account_id,
            min_sequence,
        } => (Op::AccountSnapshot, account_id, min_sequence, 0, 0),
        RecoveryOperation::PublicReplay { after, max_records } => (
            Op::PublicReplay,
            0,
            after.wal_sequence,
            after.event_index,
            max_records,
        ),
        RecoveryOperation::PrivateReplay { after, max_records } => (
            Op::PrivateReplay,
            0,
            after.wal_sequence,
            after.event_index,
            max_records,
        ),
    };
    encode!(
        output,
        recovery_request_codec,
        RecoveryRequestEncoder,
        |e| {
            e.venue_id(request.venue_id);
            e.operation(operation);
            e.subject_id(subject_id);
            e.wal_sequence(wal_sequence);
            e.event_index(event_index);
            e.max_records(max_records);
        }
    )
}

pub fn decode_recovery_request(input: &[u8]) -> Result<RecoveryRequest, CodecError> {
    use sbe::recovery_operation::RecoveryOperation as Op;
    let h = header(input)?;
    if h.template_id() != sbe::recovery_request_codec::SBE_TEMPLATE_ID {
        return Err(CodecError::UnsupportedMessage(h.template_id()));
    }
    let d = decoder!(h, recovery_request_codec, RecoveryRequestDecoder);
    let subject = d.subject_id();
    let sequence = d.wal_sequence();
    let event_index = d.event_index();
    let max_records = d.max_records();
    let snapshot = event_index == 0 && max_records == 0;
    let replay = subject == 0
        && (1..=MAX_REPLAY_RECORDS).contains(&max_records)
        && (sequence != 0 || event_index == u32::MAX);
    let after = RecoveryCursor::after_event(sequence, event_index);
    let operation = match d.operation() {
        Op::MarketSnapshot if snapshot => RecoveryOperation::MarketSnapshot {
            market_id: subject.try_into().map_err(|_| CodecError::InvalidField)?,
            min_sequence: sequence,
        },
        Op::MarketCatalog if snapshot && subject == 0 => RecoveryOperation::MarketCatalog {
            min_sequence: sequence,
        },
        Op::AccountSnapshot if snapshot => RecoveryOperation::AccountSnapshot {
            account_id: subject,
            min_sequence: sequence,
        },
        Op::PublicReplay if replay => RecoveryOperation::PublicReplay { after, max_records },
        Op::PrivateReplay if replay => RecoveryOperation::PrivateReplay { after, max_records },
        _ => return Err(CodecError::InvalidField),
    };
    Ok(RecoveryRequest {
        venue_id: d.venue_id(),
        operation,
    })
}

pub fn encode_recovery_message(
    message: &RecoveryMessage,
    output: &mut [u8],
) -> Result<usize, CodecError> {
    match *message {
        RecoveryMessage::MarketSnapshot {
            wal_sequence,
            market_id,
            status,
            bid_count,
            ask_count,
        } => encode!(output, market_snapshot_codec, MarketSnapshotEncoder, |e| {
            e.wal_sequence(wal_sequence);
            e.market_id(market_id);
            e.status((status as u8).into());
            e.bid_count(bid_count);
            e.ask_count(ask_count);
        }),
        RecoveryMessage::MarketCatalog {
            wal_sequence,
            market_count,
        } => encode!(output, market_catalog_codec, MarketCatalogEncoder, |e| {
            e.wal_sequence(wal_sequence);
            e.market_count(market_count);
        }),
        RecoveryMessage::AccountSnapshot {
            wal_sequence,
            account_id,
            order_count,
        } => encode!(
            output,
            account_snapshot_codec,
            AccountSnapshotEncoder,
            |e| {
                e.wal_sequence(wal_sequence);
                e.account_id(account_id);
                e.order_count(order_count);
            }
        ),
        RecoveryMessage::ReplayPage {
            through,
            committed_through,
            event_count,
        } => encode!(output, replay_page_codec, ReplayPageEncoder, |e| {
            e.through(through);
            e.committed_through(committed_through);
            e.event_count(event_count);
        }),
        RecoveryMessage::Error { code, watermark } => {
            encode!(output, recovery_error_codec, RecoveryErrorEncoder, |e| {
                e.code((code as u8).into());
                e.watermark(watermark);
            })
        }
        RecoveryMessage::MarketSnapshotOrder(order) => encode!(
            output,
            market_snapshot_order_codec,
            MarketSnapshotOrderEncoder,
            |e| {
                e.order_venue_id(order.order_venue_id);
                e.order_sequence(order.order_sequence);
                e.price(order.price);
                e.quantity(order.quantity);
            }
        ),
        RecoveryMessage::MarketCatalogEntry { definition, status } => encode!(
            output,
            market_catalog_entry_codec,
            MarketCatalogEntryEncoder,
            |e| {
                e.status((status as u8).into());
                put_market(e.definition_encoder(), definition)?;
            }
        ),
        RecoveryMessage::AccountSnapshotOrder(AccountSnapshotOrder {
            order,
            market_id,
            side,
            priority_sequence,
        }) => encode!(
            output,
            account_snapshot_order_codec,
            AccountSnapshotOrderEncoder,
            |e| {
                e.order_venue_id(order.order_venue_id);
                e.order_sequence(order.order_sequence);
                e.price(order.price);
                e.quantity(order.quantity);
                e.market_id(market_id);
                e.side((side as u8).into());
                e.priority_sequence(priority_sequence);
            }
        ),
    }
}

pub fn decode_recovery_message(input: &[u8]) -> Result<RecoveryMessage, CodecError> {
    let h = header(input)?;
    Ok(match h.template_id() {
        sbe::market_snapshot_codec::SBE_TEMPLATE_ID => {
            let d = decoder!(h, market_snapshot_codec, MarketSnapshotDecoder);
            RecoveryMessage::MarketSnapshot {
                wal_sequence: d.wal_sequence(),
                market_id: d.market_id(),
                status: decode_status(d.status())?,
                bid_count: d.bid_count(),
                ask_count: d.ask_count(),
            }
        }
        sbe::market_catalog_codec::SBE_TEMPLATE_ID => {
            let d = decoder!(h, market_catalog_codec, MarketCatalogDecoder);
            RecoveryMessage::MarketCatalog {
                wal_sequence: d.wal_sequence(),
                market_count: d.market_count(),
            }
        }
        sbe::account_snapshot_codec::SBE_TEMPLATE_ID => {
            let d = decoder!(h, account_snapshot_codec, AccountSnapshotDecoder);
            RecoveryMessage::AccountSnapshot {
                wal_sequence: d.wal_sequence(),
                account_id: d.account_id(),
                order_count: d.order_count(),
            }
        }
        sbe::replay_page_codec::SBE_TEMPLATE_ID => {
            let d = decoder!(h, replay_page_codec, ReplayPageDecoder);
            RecoveryMessage::ReplayPage {
                through: d.through(),
                committed_through: d.committed_through(),
                event_count: d.event_count(),
            }
        }
        sbe::recovery_error_codec::SBE_TEMPLATE_ID => {
            let d = decoder!(h, recovery_error_codec, RecoveryErrorDecoder);
            RecoveryMessage::Error {
                code: decode_code(d.code())?,
                watermark: d.watermark(),
            }
        }
        sbe::market_snapshot_order_codec::SBE_TEMPLATE_ID => {
            let d = decoder!(h, market_snapshot_order_codec, MarketSnapshotOrderDecoder);
            RecoveryMessage::MarketSnapshotOrder(SnapshotOrder {
                order_venue_id: d.order_venue_id(),
                order_sequence: d.order_sequence(),
                price: d.price(),
                quantity: d.quantity(),
            })
        }
        sbe::market_catalog_entry_codec::SBE_TEMPLATE_ID => {
            let d = decoder!(h, market_catalog_entry_codec, MarketCatalogEntryDecoder);
            let status = decode_status(d.status())?;
            RecoveryMessage::MarketCatalogEntry {
                definition: market(d.definition_decoder())?,
                status,
            }
        }
        sbe::account_snapshot_order_codec::SBE_TEMPLATE_ID => {
            let d = decoder!(h, account_snapshot_order_codec, AccountSnapshotOrderDecoder);
            RecoveryMessage::AccountSnapshotOrder(AccountSnapshotOrder {
                order: SnapshotOrder {
                    order_venue_id: d.order_venue_id(),
                    order_sequence: d.order_sequence(),
                    price: d.price(),
                    quantity: d.quantity(),
                },
                market_id: d.market_id(),
                side: decode_side(d.side())?,
                priority_sequence: d.priority_sequence(),
            })
        }
        id => return Err(CodecError::UnsupportedMessage(id)),
    })
}

fn decode_status(value: sbe::market_status::MarketStatus) -> Result<MarketStatus, CodecError> {
    use sbe::market_status::MarketStatus as Value;
    match value {
        Value::Active => Ok(MarketStatus::Active),
        Value::Paused => Ok(MarketStatus::Paused),
        Value::Retired => Ok(MarketStatus::Retired),
        _ => Err(CodecError::InvalidField),
    }
}

fn decode_side(value: sbe::side::Side) -> Result<Side, CodecError> {
    use sbe::side::Side as Value;
    match value {
        Value::Buy => Ok(Side::Buy),
        Value::Sell => Ok(Side::Sell),
        _ => Err(CodecError::InvalidField),
    }
}

fn decode_code(
    value: sbe::recovery_error_code::RecoveryErrorCode,
) -> Result<RecoveryErrorCode, CodecError> {
    use sbe::recovery_error_code::RecoveryErrorCode as Value;
    match value {
        Value::InvalidRequest => Ok(RecoveryErrorCode::InvalidRequest),
        Value::Unauthorized => Ok(RecoveryErrorCode::Unauthorized),
        Value::UnknownMarket => Ok(RecoveryErrorCode::UnknownMarket),
        Value::CursorAhead => Ok(RecoveryErrorCode::CursorAhead),
        Value::CursorExpired => Ok(RecoveryErrorCode::CursorExpired),
        Value::Unavailable => Ok(RecoveryErrorCode::Unavailable),
        _ => Err(CodecError::InvalidField),
    }
}
