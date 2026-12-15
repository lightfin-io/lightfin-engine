# Market sharding design

Lightfin currently runs one matching writer for every market. A sweep on one
market can hold up orders on another even with maker-visit and encoded-record
limits. Run several independent engine groups so markets on different groups
can match and commit concurrently. Each group owns complete books for its
assigned markets, including all orders and price-time priority state.
[Single-writer sweep benchmark](../README.md#single-writer-sweep-latency)

This proposal specifies the first sharded deployment. A market stays on its
assigned shard for the life of that WAL history. Markets sharing a shard still
share one writer. Place hot markets on separate shards according to measured
load.

## Engine groups

Run the existing replicated server once per voter per shard. Each shard has
one Raft group with three voters on separate failure domains. Each voter has
its own WAL directory, hard state, checkpoints, and command, replication, and
recovery listeners. A serving leader has its own matching writer, proposal
queue, and feed publishers. Distribute leaders across cores and budget disk
bandwidth and network queues for co-located voters. Start with dedicated
listeners and bounded queues per group so a stalled shard cannot fill a shared
application queue. Co-located groups still compete for host resources.

Bind each WAL to a stable `shard_id`, a unique `history_id`, and its shard's
bootstrap configuration and market assignments. All replicas agree on the
binding. Startup, peer handshakes, and snapshot installation verify shard and
history identity, since Raft terms and voter IDs can coincide across groups.
Store and verify those identities in checkpoint archives as well.

Keep the existing plan, journal, and apply path inside each group. One
command produces one record. The leader may apply that record speculatively
and publishes acknowledgements and feeds only after quorum commit. A leader
change discards the speculative suffix and uses the existing current-term
readiness barrier for that shard. An unavailable group stalls commands and
recovery for its markets while ready groups continue. [Raft replication](replication.md)

## Gateway routing and retries

Deploy a routing table that assigns each venue-wide market ID and symbol to
exactly one shard. Reserve the ID and symbol before listing, including for
markets initially absent from the shard's catalog. The assignment remains
reserved after retirement. The gateway and shard voters load the assignments
before serving. The gateway keeps a separate set of voter endpoints and a
discovered leader per shard. A redirect or timeout updates discovery only for
the original shard.

| Request | Route |
| --- | --- |
| Place | Resolve the explicit market ID through the routing table. |
| Cancel or amend | Resolve the original order's market from the gateway's durable order mapping. Include that market ID with the original order ID. |
| List, pause, resume, or retire | Resolve the target market ID through its reserved assignment. On listing, verify the assigned symbol as well. |
| Market snapshot | Query a recovery endpoint for the owning shard and pass the minimum sequence required for that shard. |

Carry `(shard_id, history_id)` in the trusted request and response framing.
Before sequence handling, the server verifies these fields and the command's
market assignment. A mismatch returns a routing error without consuming a
sequence or writing a record. Cancel and amend additionally check the order's
stored market before changing it, using the normal journaled rejection path
when the order lookup fails or its market disagrees. The gateway validates
the identity on receipts and redirects. A packed datagram contains commands
for one shard history.

Command sequences start at one and are contiguous independently for each
`(shard_id, history_id, venue_id)`, where `venue_id` is the numeric gateway
stream ID. Use the same namespace for order IDs. The gateway persists the
route, exact outgoing bytes, sequence allocation, and any risk reservation
in one transaction before sending. Keep the order-to-market mapping with the
gateway's durable order state. Within each stream, retry the same bytes and
sequence on the same history, including after a lost acknowledgement or leader
change. A gap or backpressure on one stream leaves other shards' outboxes free
to advance. If an outcome expires, reconcile the original command through
retained history before issuing a replacement. [Gateway sequencing](protocol.md#venue-contract)

A command and its matching effects belong to one shard. Venue-wide balances,
positions, and risk reservations stay in the venue ledger. Serialize concurrent
reservations against shared balances there, before assigning commands to
shards. If an operation requires atomic matching across books on different
shards, it needs a separate design. [Venue clearing](venue-cleared-matching.md)

## Feeds and replay

Publish one public stream and one private stream per shard. Every frame
carries its shard and history identity. Within each stream, the Raft term is
the publisher epoch and packet sequences detect UDP gaps. Terms, packet
sequences, and WAL sequences from different shards have independent ordering.

Use `(shard_id, history_id, wal_sequence, event_index)` to identify and replay
events and `(shard_id, history_id, wal_sequence, fill_index)` to identify an
execution for settlement. A consumer saves one cursor per shard history and
projection. Apply all private effects of one WAL record and advance its
cursor in the same venue transaction. Concurrent projection workers must
serialize writes to shared ledger rows and deduplicate by the full execution
identity. A UDP gap or new term triggers replay from the saved cursor for the
affected stream. Resume live consumption when replay has covered that
stream's buffered handoff point. If a follower is behind, wait or use another
voter from the same history. A cursor for a different history is rejected.
[Existing replay and handoff contract](protocol.md#tcp-recovery)

A market snapshot and each shard-local catalog or account snapshot report
their own committed boundary. A venue-wide catalog or view of working orders
fans out to the relevant shards and carries the resulting set of shard
boundaries. It reports missing shards explicitly. A combined result has no
single atomic WAL position. A private cursor that has expired needs retained
executions or a reconciled venue checkpoint, since a working-order snapshot
contains no history of fully filled orders. [Execution reconciliation](venue-cleared-matching.md#execution-identity-and-reconciliation)

## Deployment and validation

Bootstrap fresh groups and configure gateway routing, grants, recovery endpoints,
and feed subscriptions before opening ingress. Keep retention, lag monitoring,
voter replacement, and restore status per shard. Before reopening a shard after
cluster loss, fence the former voters and reconcile its archive against the
venue outbox and execution ledger. Preserve the history ID only when recovery
can verify the committed prefix through the last externally visible record
and start publishing in a higher Raft term. A reseed that cannot establish
continuity uses a fresh history ID. Suspend retries from the former history
and resolve them during reconciliation before accepting commands for the replacement.
[Cluster recovery](cluster-recovery.md)

- Start two fresh groups. Interleave commands from one gateway across them and
  verify independent contiguous sequences, duplicate retries, and outcome
  expiry. Send a command to the wrong shard at its next expected sequence and
  verify no WAL append or sequence change. Exercise listing and cancel/amend
  routing after restarting the gateway.
- Lose a leader while a fill and its acknowledgement are in flight. Recover the
  original outcome and replay the fill at its original coordinate once. Verify
  that the other group keeps committing during failover and while the affected
  group has no quorum. Reject a snapshot or peer from the other group even
  when its term and voter ID match.
- Generate the same WAL sequence and fill index on both shards for one venue
  account. Verify that both executions post once. Drop packets and trigger
  replay on one shard while the other cursor advances. Check that the account
  view exposes both boundaries and reports a missing shard as incomplete.
- Compare the same two markets on one group and on two groups with `data` sync,
  both feeds enabled, and comparable per-voter hardware. Under balanced load,
  measure aggregate committed commands per second and per-market send-to-commit
  p99 and p99.9. Under skewed load, run the 256-maker sweep on the hot market
  and measure the cold market's IOC latency against its probe-only baseline.
  Measure matching-thread time and WAL, network, and CPU saturation alongside
  commit latency to account for shared resources. [Performance runbook](ec2-cluster.md)
