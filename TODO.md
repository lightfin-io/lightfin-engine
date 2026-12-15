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

## Scale past one matching core

The replication throughput plan deferred sharding to this list. One leader
matches every market, so a hot market or a pathological sweep stalls the
others.

- Design market-sharded engine groups: one WAL and Raft group per shard,
  gateway routing by market, and per-shard feeds and recovery cursors.
