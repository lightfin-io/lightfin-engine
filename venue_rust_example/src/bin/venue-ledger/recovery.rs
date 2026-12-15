use std::io::ErrorKind;
use std::thread;
use std::time::{Duration, Instant};

use anyhow::{Result, bail, ensure};
use lightfin_venue_sdk::{
    Error, PrivateFeed, RecoveryClient,
    wire::{PrivateEventFrame, RecoveryCursor, RecoveryErrorCode},
};

use super::projection::Ledger;

const FOLLOW_TIMEOUT: Duration = Duration::from_secs(10);
const PAGE_RECORDS: u16 = 16;
const CATCH_UP_RETRY: Duration = Duration::from_millis(50);

pub struct Recovery<'a> {
    ledger: &'a Ledger,
    client: RecoveryClient,
    cursor: u64,
    partial: Vec<PrivateEventFrame>,
    anchored: bool,
}

impl<'a> Recovery<'a> {
    pub fn new(ledger: &'a Ledger, client: RecoveryClient) -> Result<Self> {
        Ok(Self {
            ledger,
            client,
            cursor: ledger.cursor()?,
            partial: Vec::new(),
            anchored: false,
        })
    }

    pub fn catch_up(&mut self, anchor: u64) -> Result<()> {
        self.partial.clear();
        let mut target = None;
        let deadline = Instant::now() + FOLLOW_TIMEOUT;
        loop {
            let after = RecoveryCursor::after_record(self.cursor);
            let page = match self.client.replay_private(after, PAGE_RECORDS) {
                Ok(page) => page,
                Err(Error::RecoveryRefused {
                    code: RecoveryErrorCode::CursorExpired,
                    watermark,
                }) => {
                    bail!(
                        "replay starts at WAL {watermark}. Restore a reconciled ledger checkpoint or archive."
                    );
                }
                Err(Error::RecoveryRefused {
                    code: RecoveryErrorCode::CursorAhead | RecoveryErrorCode::Unavailable,
                    ..
                }) if Instant::now() < deadline => {
                    thread::sleep(CATCH_UP_RETRY);
                    continue;
                }
                Err(error) => return Err(error.into()),
            };
            let target = *target.get_or_insert(page.committed_through.max(anchor));
            for frame in page.events {
                self.apply(frame)?;
            }
            ensure!(
                self.partial.is_empty(),
                "replay page ended inside a private WAL record"
            );
            if self.cursor < page.through {
                self.ledger.apply(page.through, &[])?;
                self.cursor = page.through;
            }
            if self.cursor >= target {
                return Ok(());
            }
            if page.through == page.committed_through {
                ensure!(
                    Instant::now() < deadline,
                    "recovery node has not reached WAL {target}"
                );
                thread::sleep(CATCH_UP_RETRY);
            }
        }
    }

    pub fn follow_until(&mut self, feed: &mut PrivateFeed, target: u64) -> Result<()> {
        let deadline = Instant::now() + FOLLOW_TIMEOUT;
        while self.cursor < target {
            ensure!(
                Instant::now() < deadline,
                "timed out waiting for private WAL record {target}"
            );
            match feed.read() {
                Ok((event, gap)) if !self.anchored || gap.is_some() => {
                    self.catch_up(event.wal_sequence)?;
                    self.anchored = true;
                }
                Ok((event, _)) if event.wal_sequence > self.cursor => self.apply(event)?,
                Ok(_) => {}
                Err(Error::Io(error))
                    if matches!(error.kind(), ErrorKind::TimedOut | ErrorKind::WouldBlock) =>
                {
                    self.catch_up(target)?;
                }
                Err(error) => return Err(error.into()),
            }
        }
        Ok(())
    }

    fn apply(&mut self, frame: PrivateEventFrame) -> Result<()> {
        ensure!(
            frame.event_index as usize == self.partial.len()
                && frame.event_index < frame.event_count,
            "unexpected event index {} at WAL {}",
            frame.event_index,
            frame.wal_sequence
        );
        if let Some(first) = self.partial.first() {
            ensure!(
                frame.wal_sequence == first.wal_sequence && frame.event_count == first.event_count,
                "interrupted private WAL record {}",
                first.wal_sequence
            );
        }
        self.partial.push(frame);
        if frame.event_index + 1 == frame.event_count {
            self.ledger.apply(frame.wal_sequence, &self.partial)?;
            self.cursor = frame.wal_sequence;
            self.partial.clear();
        }
        Ok(())
    }
}
