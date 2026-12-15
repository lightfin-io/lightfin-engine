use std::cmp::Reverse;

use thiserror::Error;

use crate::{
    AccountId, AccountSnapshot, Books, CommittedLog, EngineError, EngineState, Market, MarketId,
    MarketSnapshot, MarketSnapshotOrder, MarketStatus, OpenOrder, OrderSide, ReadError,
    VenueConfig, hex, record,
};

/// An independent read-side state machine. It applies the same records as
/// the engine, but holds no writer or proposal handles.
pub struct CommittedSnapshots {
    log: CommittedLog,
    venue: VenueConfig,
    fingerprint: [u8; 32],
    cached: Option<(EngineState, Books)>,
}

#[derive(Debug, Error)]
pub enum SnapshotReadError {
    #[error("node is committed through {committed_through}")]
    Ahead { committed_through: u64 },
    #[error("committed snapshot is temporarily unavailable")]
    Unavailable,
    #[error(transparent)]
    Engine(#[from] EngineError),
    #[error(transparent)]
    Wal(#[from] wal::WalError),
}

impl CommittedSnapshots {
    pub(crate) fn new(log: CommittedLog, venue: VenueConfig, fingerprint: [u8; 32]) -> Self {
        Self {
            log,
            venue,
            fingerprint,
            cached: None,
        }
    }

    /// Updates the cache through an exact local commit watermark. A newer
    /// checkpoint can win a race with either opening a snapshot or reading
    /// its suffix. Retry from that checkpoint if it does.
    pub fn read(&mut self, min_sequence: u64) -> Result<SnapshotView<'_>, SnapshotReadError> {
        let dir = self.log.directory();
        for _ in 0..3 {
            let committed = self.log.commit_sequence();
            if committed == 0 || self.log.failed() {
                return Err(SnapshotReadError::Unavailable);
            }
            if min_sequence > committed {
                return Err(SnapshotReadError::Ahead {
                    committed_through: committed,
                });
            }
            let boundary = wal::latest_snapshot_seq(dir)?.unwrap_or(0);
            if boundary > committed {
                continue;
            }

            // Discard the cache on any failure. A failed apply can leave a
            // partly updated state and must never be reused.
            let cached = self.cached.take();
            let result = match cached {
                Some((state, books)) if state.applied_through >= boundary => Ok((state, books)),
                _ => self.load_base(committed),
            }
            .and_then(|(mut state, mut books)| {
                wal::visit_through(dir, state.applied_through, committed, |entry| {
                    let sequence = entry.index;
                    if entry.kind == wal::EntryKind::Normal && !entry.payload.is_empty() {
                        let record = record::decode(sequence, &entry.payload)?;
                        state
                            .apply(&mut books, &record, sequence)
                            .map_err(|reason| EngineError::Replay { sequence, reason })?;
                    } else {
                        state.applied_through = sequence;
                    }
                    Ok::<(), EngineError>(())
                })?;
                Ok((state, books))
            });
            match result {
                Ok((state, books)) if !self.log.failed() => {
                    let (state, books) = self.cached.insert((state, books));
                    return Ok(SnapshotView { state, books });
                }
                Ok(_) => return Err(SnapshotReadError::Unavailable),
                Err(_) if wal::latest_snapshot_seq(dir)?.unwrap_or(0) > boundary => continue,
                Err(error) => return Err(error),
            }
        }
        Err(SnapshotReadError::Unavailable)
    }

    fn load_base(&self, committed: u64) -> Result<(EngineState, Books), SnapshotReadError> {
        let state = match wal::load_latest_snapshot(self.log.directory())? {
            Some(snapshot) => {
                let sequence = snapshot.index;
                if sequence > committed {
                    return Err(SnapshotReadError::Unavailable);
                }
                let mut state = EngineState::decode_snapshot(&snapshot.payload)
                    .map_err(|source| EngineError::Decode { sequence, source })?;
                if state.fingerprint != self.fingerprint {
                    return Err(EngineError::FingerprintMismatch {
                        recorded: hex(&state.fingerprint),
                        configured: hex(&self.fingerprint),
                    }
                    .into());
                }
                state.applied_through = sequence;
                state
            }
            // This reader never looks up command outcomes.
            None => EngineState::new(self.fingerprint, 0),
        };
        let books = state
            .rebuild_books(&self.venue)
            .map_err(|reason| EngineError::Replay {
                sequence: state.applied_through,
                reason,
            })?;
        Ok((state, books))
    }
}

/// A point-in-time view of committed state.
pub struct SnapshotView<'a> {
    pub(crate) state: &'a EngineState,
    pub(crate) books: &'a Books,
}

impl SnapshotView<'_> {
    /// Returns an account's committed open orders in priority order.
    pub fn account(&self, account: AccountId) -> AccountSnapshot {
        let wal_sequence = self.state.applied_through;
        let mut open_orders: Vec<OpenOrder> = self
            .state
            .open_orders()
            .filter(|order| order.account == account)
            .copied()
            .collect();
        open_orders.sort_unstable_by_key(|order| (order.priority_sequence, order.order_id));
        AccountSnapshot {
            wal_sequence,
            account,
            open_orders,
        }
    }

    /// Returns market definitions and statuses at one committed WAL position.
    pub fn catalog(&self) -> (u64, Vec<(Market, MarketStatus)>) {
        let mut markets: Vec<_> = self
            .books
            .markets()
            .map(|market| (market.definition.clone(), market.status))
            .collect();
        markets.sort_unstable_by_key(|(definition, _)| definition.id);
        (self.state.applied_through, markets)
    }

    /// Builds a deterministic public order-book snapshot without exposing
    /// account ownership or collateral. This is a cold bootstrap/gap-repair
    /// path and deliberately allocates.
    pub fn market(&self, market_id: MarketId) -> Result<MarketSnapshot, ReadError> {
        let wal_sequence = self.state.applied_through;
        let status = self
            .books
            .market(market_id)
            .ok_or(ReadError::UnknownMarket(market_id))?
            .status;
        let mut bids: Vec<&OpenOrder> = Vec::new();
        let mut asks: Vec<&OpenOrder> = Vec::new();
        for order in self
            .state
            .open_orders()
            .filter(|order| order.market_id == market_id)
        {
            match order.side {
                OrderSide::Buy => bids.push(order),
                OrderSide::Sell => asks.push(order),
            }
        }
        bids.sort_unstable_by_key(|order| {
            (
                Reverse(order.price),
                order.priority_sequence,
                order.order_id,
            )
        });
        asks.sort_unstable_by_key(|order| (order.price, order.priority_sequence, order.order_id));

        let public_order = |order: &OpenOrder| MarketSnapshotOrder {
            order_id: order.order_id,
            price: order.price,
            quantity: order.quantity,
        };
        Ok(MarketSnapshot {
            wal_sequence,
            market_id,
            status,
            bids: bids.into_iter().map(public_order).collect(),
            asks: asks.into_iter().map(public_order).collect(),
        })
    }
}
