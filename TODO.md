# TODO

## Serve snapshots and replay from the `lightfin` server

The shipped server publishes best-effort UDP feeds but offers no reliable
channel to repair them. `Engine::market_snapshot`, `account_snapshot`, and
`replay_public_batch`/`replay_private_batch` are only reachable in-process,
and the only working recovery path is the standalone
`crates/transport/examples/venue_recovery.rs`, which embeds a single-instance
engine behind an ad-hoc Unix socket. A clustered venue that sees a feed gap
(the EC2 runs dropped up to 1,538 private events in one trial) cannot recover
without writing its own embedder.

- Add a reliable request/response endpoint (TCP, SBE-framed) to the server for
  market snapshots, the market catalog, account snapshots, and bounded
  public/private replay pages from a `RecoveryCursor`.
- Serve it from followers as well as the leader, gated on the committed
  watermark, so recovery traffic stays off the matching thread.
- Authorize it with the gateway grants, and add a separate permission for the
  private feed.
- Port `venue-ledger` recovery and the SDK to it, and retire the example
  embedder.
- Rewrite the recovery sections of `docs/protocol.md` against the wire
  messages. They currently tell venues to call Rust APIs, which breaks the
  rule that venue protocol docs stay language-independent. Move the embedding
  API notes to `docs/engine.md`.

## Tolerate a torn WAL tail that fails its CRC

`repair_tail_and_max_seq` repairs a tail that ends mid-entry, but a crash can
also leave a complete-length final entry whose payload never reached the disk,
which reads back as zeros or stale bytes. That fails the CRC and is reported
as mid-file corruption, so the node refuses to start. This is most likely at
`page-cache` sync after power loss.

- Treat a CRC or kind failure in the last segment as a torn tail when every
  byte from that entry to end of file is zero, or when no valid entry
  follows. Keep failing closed for a bad entry followed by valid ones.
- Decide what a replicated node does when the dropped tail is at or below its
  recorded `HardState.commit`: refetch from the leader rather than start with
  a commit index beyond its log.
- Extend `crates/engine/tests/crash_consistency.rs` with zero-filled and
  garbage-filled tails at every sync level.

## Authenticate the replication plane

Peers now must present a configured node ID and keep to it, but the handshake
is unauthenticated. Any host that can reach TCP 7001 can impersonate a voter,
send votes or appends with a higher term, and make the node buffer frames of
up to 64 MiB per connection. The deploy guide relies on network rules alone.

- Add mutual TLS or a pre-shared-key challenge to the peer handshake, keyed
  per cluster.
- Cap concurrent inbound connections per peer ID and drop superseded ones.

## Restrict command-plane health probes

`Health` is answered before the gateway check, to any source. The response
reveals leadership, term, and WAL positions, and it is sent to whatever source
address the datagram claims. Send failures no longer stop the server, but the
probe is still a small reflection and disclosure surface.

- Add a `health_sources` allow-list to the venue config (defaulting to the
  gateway IPs plus loopback), and count refused probes.

## Remove per-command allocations from the ack path

Each command allocates an `Arc<[u8]>` for its WAL payload, and each placement
with fills allocates a `Vec<RecordedFill>`. `UdpServer::pending` is a sorted
`Vec` drained from the front on every flush, which shifts every still-pending
entry of about 330 bytes.

- Use the WAL's `append_recyclable` with a payload pool on the leader.
- Make `pending` a ring buffer (`VecDeque`) and keep the sorted insert for
  replayed duplicates.
- Record before/after numbers with `order_hot_path` and the EC2 loadgen run.

## Wake replicated commit waiters instead of polling

On a replicated engine, `Commit::confirm` polls the shared commit index with
`tokio::time::sleep(200µs)`. Tokio's timer has millisecond resolution, so each
embedded caller waits at least 1 ms per poll. The UDP server does not use this
path, but `submit_committed` and in-process embedders do.

- Have the consensus driver signal commit-index advances (for example a
  `tokio::sync::watch` alongside the atomic) and await that.

## Scale past one matching core

The replication throughput plan deferred sharding to this list. One leader
matches every market, so a hot market or a pathological sweep stalls the
others.

- Design market-sharded engine groups: one WAL and Raft group per shard,
  gateway routing by market, and per-shard feeds and recovery cursors.
