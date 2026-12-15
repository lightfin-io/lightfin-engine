use std::sync::Arc;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};

use tokio::sync::Notify;
use wal::WalError;

/// Read side of the quorum commit watermark shared by the engine and driver.
#[derive(Debug, Clone)]
pub struct ReplicationProgress(Arc<Progress>);

#[derive(Debug, Default)]
struct Progress {
    committed: AtomicU64,
    failed: AtomicBool,
    changed: Notify,
}

/// The consensus driver's write side. Dropping it closes uncommitted waits.
pub struct ReplicationProgressWriter(Arc<Progress>);

impl ReplicationProgress {
    /// Create a watermark at zero and its sole publisher.
    pub fn channel() -> (Self, ReplicationProgressWriter) {
        let progress = Arc::new(Progress::default());
        (Self(progress.clone()), ReplicationProgressWriter(progress))
    }

    pub fn sequence(&self) -> u64 {
        self.0.committed.load(Ordering::Acquire)
    }

    pub fn failed(&self) -> bool {
        self.0.failed.load(Ordering::Acquire)
    }

    pub(crate) async fn wait(&self, sequence: u64) -> Result<(), WalError> {
        loop {
            // Capture notifications before reading either atomic. Notify
            // records broadcasts for this future even before its first poll.
            let changed = self.0.changed.notified();
            // Observe terminal failure before checking the final commit index.
            let failed = self.failed();
            if self.sequence() >= sequence {
                return Ok(());
            }
            if failed {
                return Err(WalError::Closed);
            }
            changed.await;
        }
    }
}

impl ReplicationProgressWriter {
    /// Publish an index after the driver has confirmed quorum durability.
    pub fn advance(&mut self, sequence: u64) {
        let progress = &self.0;
        if sequence > progress.committed.load(Ordering::Relaxed)
            && !progress.failed.load(Ordering::Relaxed)
        {
            progress.committed.store(sequence, Ordering::Release);
            progress.changed.notify_waiters();
        }
    }

    /// Stop outstanding waits after a terminal driver failure.
    pub fn fail(&mut self) {
        let progress = &self.0;
        if !progress.failed.swap(true, Ordering::Release) {
            progress.changed.notify_waiters();
        }
    }
}

impl Drop for ReplicationProgressWriter {
    fn drop(&mut self) {
        self.fail();
    }
}
