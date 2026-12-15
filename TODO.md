# TODO

## Authenticate the replication plane

Peers now must present a configured node ID and keep to it, but the handshake
is unauthenticated. Any host that can reach TCP 7001 can impersonate a voter,
send votes or appends with a higher term, and make the node buffer frames of
up to 64 MiB per connection. The deploy guide relies on network rules alone.

- Add mutual TLS or a pre-shared-key challenge to the peer handshake, keyed
  per cluster.
- Cap concurrent inbound connections per peer ID and drop superseded ones.

## Remove per-command allocations from the ack path

Each command allocates an `Arc<[u8]>` for its WAL payload, and each placement
with fills allocates a `Vec<RecordedFill>`.

- Use the WAL's `append_recyclable` with a payload pool on the leader.
- Record before/after numbers with `order_hot_path` and the EC2 loadgen run.

## Implement market sharding support

Separate quorums can already serve disjoint markets. Add routing and identity
checks so gateways and operators can use them as one venue.
[Market sharding design](lightfin_engine/docs/market-sharding.md)

- Add SDK routing from market IDs to quorum-specific clients. Reject duplicate
  assignments and keep leader redirects and retries within the assigned quorum.
  Use the order's persisted market route for cancels and amendments, with an
  independent command sequence and outbox per shard history.
- Bind each WAL and checkpoint to a shard and history ID. Carry and validate
  those IDs in peer handshakes, commands, replies, feeds, and recovery. Reject
  misrouted commands before consuming a sequence. Include the market ID in
  cancels and amendments and verify it against the stored order.
- Extend deployment tooling to configure multiple quorums with separate storage,
  endpoints, and feed destinations. Validate market assignments before startup.
- Verify with two quorums that retries survive failover, the healthy shard keeps
  committing, and replay advances independently without mixing histories.
