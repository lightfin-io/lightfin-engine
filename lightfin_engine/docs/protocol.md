# Lightfin trusted gateway protocol

Lightfin receives already-authorized commands from a venue gateway. This is
not a public API: authentication, entitlement checks, rate limits, REST,
WebSocket, and FIX are the venue's responsibility.

## Venue contract

- The venue assigns every gateway session a stable non-zero `venue_id` and
  configures its source IPs and permissions on every engine node.
- A venue persists its next command sequence and never reuses a
  `(venue_id, sequence)` for different command bytes.
- Sequences start at one and increase by exactly one.
- A UDP message fits in one datagram. Packing
  several complete messages into one datagram is allowed (see
  [Packing](#packing)).
- A venue may pipeline commands. Lightfin does not buffer or reorder a gap:
  commands after a gap receive `NotApplied { expected_sequence }` and the
  venue retransmits from that sequence.
- A venue retains every unacknowledged command until it receives a durable
  `Committed` response.
- A timeout is not evidence of failure. The venue retransmits the identical
  command; Lightfin's durable command identity makes this idempotent.
- Health requests are unsequenced.

## Gateway permissions

Configure a `[[gateway]]` entry for each gateway in the venue TOML.

```toml
[[gateway]]
venue_id = 7
source_ips = ["192.0.2.17"]
permissions = ["trading", "public_recovery"]
```

The numeric gateway `venue_id` identifies a command sequence stream.
The top-level string `venue_id` identifies the venue's durable history.
Each sequenced UDP command and unsequenced TCP recovery request needs a
configured ID, a matching source IP, and the permission for that request.
Source ports can change between retries.

| Permission | Requests |
| --- | --- |
| `trading` | Place, cancel, and amend |
| `market_administration` | List markets and change market status |
| `public_recovery` | Market snapshots, catalog, and public replay |
| `private_recovery` | Account snapshots and private replay for the whole venue |

Use separate source IPs and stream IDs for gateways with different privileges.
Processes sharing an IP share the grants for that address. Use a private
network that enforces source IP ownership. Lightfin checks the peer IP
and the configured grants. Venue gateways enforce user entitlements.

A denied UDP command receives `ProtocolError { Unauthorized }` (7) from any
node, with no change to the sequence or WAL. TCP recovery returns
`RecoveryError { Unauthorized }`. Configure identical grants on all voters so
they enforce the same policy across failover. Grant changes take effect at
process startup and can use the existing WAL and sequence streams.

Health probes use the source IP alone. If the top-level `health_sources` field
is omitted, Lightfin allows the configured gateway source IPs and loopback
addresses. An explicit list of IP addresses replaces that default. Use
`health_sources = []` to disable replies. Each refused probe increments
`refused_health_probes` and is dropped silently.

## Framing

The [Lightfin SBE schema](../schema/lightfin.xml) defines commands, acknowledgements, feed events, and recovery messages. It uses FIX Simple Binary Encoding with Lightfin application templates. A venue may generate its own bindings or use the [Rust venue SDK](../../sdk/rust/README.md).

All integers are little-endian. UDP and TCP use the same frame layout.

| Offset | Bytes | Field |
| ---: | ---: | --- |
| 0 | 4 | Total frame length including this prefix |
| 4 | 2 | SBE fixed block length |
| 6 | 2 | SBE template ID |
| 8 | 2 | SBE schema ID (77) |
| 10 | 2 | SBE schema version (4) |
| 12 | block length | Generated message body |

The four-byte length prefix is Lightfin framing. Pass offset 4 to an SBE message-header accessor and offset 12 to a body accessor. All templates in this revision have fixed blocks. Validate the frame boundary, schema, version, template, exact block length, required enum values and reserved fields before acting on a frame. A place order uses 64 bytes including framing. Price and quantity are unsigned integers scaled by 1e8.

Command and reply bodies start with the venue ID and command sequence. A durable reply includes the original WAL sequence. A successful placement uses `CommittedPlaced`. Cancel uses `CommittedVenueCancelled` (111) with the cancelled quantity. Market lifecycle and rejected commands have their own committed reply templates. A `ProtocolError` is a separate session-level reply. In particular, `OutcomeExpired` means a prior result has aged out of the engine's deduplication window and requires reconciliation. A `NotLeader` redirect carries address family 0 (unknown), 4 or 6, a port and sixteen address bytes. IPv4 uses the first four bytes.

### Order prices

`Place.price` and `Amend.price` are scaled `uint64` fields and must be
strictly positive. For a market order, `Place.price` is the worst
acceptable execution price. A zero order price fails price validation with
`InvalidPrice`. An order price must be an exact tick multiple and fall
within any enabled inclusive collars. A zero market `minPrice` or
`maxPrice` disables that bound.

### Order work limits

One `Place` may inspect up to 256 crossing makers, including a maker that
triggers self-trade prevention. This caps a placement at 257 public events
and 257 private events. If the walk needs another maker or the encoded WAL
payload exceeds 8 KiB, the entire placement receives `CommittedRejected`
with reason `OrderWorkLimit` (18). The rejection consumes the command
sequence, and retries within the deduplication window return its original WAL
position. The same rule applies to GTC, IOC and fill-or-kill orders. These
budgets apply alongside the market's `max_order_quantity`.

### Targeting an open order

`Cancel` (2) and `Amend` (9) require the original order's `marketId` and
`orderSequence`. Send a fresh command sequence in the same gateway stream.
The targeted order must belong to the supplied account. An absent order or
one on a different market returns `CommittedRejected` with `OrderNotFound`
(9). This consumes the command sequence and retries return the original
outcome within the deduplication window.

### Atomic amendment

`Amend` (9) replaces the price and remaining quantity of an open order in
an active market. The replacement keeps its order ID, market, and side.
It is a GTC limit order with the request's post-only and self-trade prevention
flags.

`quantity` is the desired working quantity at sequencing time, before any
replacement fills. It excludes prior fills. Same-price reductions and
unchanged quantities retain FIFO priority. A price change or size increase
gains new priority if any quantity rests. The usual price, size, and maker
work limits apply. A business rejection leaves the original order and any
potential makers untouched. If self-trade prevention would halt the
replacement, the whole command is rejected with `WouldSelfTrade` (24), even
if the planner had already found fills against other accounts.

`CommittedAmended` (112) reports the original remaining quantity at
sequencing, the quantity filled by the replacement, the actual resting
quantity, and whether priority was retained. A zero resting quantity means
the replacement filled completely. Retrying the same command returns its
original committed outcome and WAL sequence within the deduplication window.

### Packing

Send one or more complete frames back-to-back in a command-plane datagram, up to 1,400 bytes including the length prefixes. A packet fits 21 place orders. Walk every reply in each datagram. Several durable acknowledgements may arrive packed together even when the sender issued commands individually. Lightfin skips a well-delimited invalid frame and stops at a broken frame boundary.

Packing preserves independent sequencing and outcomes. When two orders
in one datagram commit, each has its own WAL record even if the orders
target different markets. [Multileg execution](derivatives-integration.md#trade-multiple-legs)

Live public and private feeds use the same datagram size and packing. Walk every frame in a feed datagram in order. Each event frame carries its own packet sequence, including when several events share a datagram.

## Durability

`Committed` means the command's complete state transition is present in the
Lightfin WAL. Lightfin may apply later commands while a group fsync is in
flight, but it does not publish their private outcome or public market event
before the corresponding record becomes durable.

Transport receipt, socket writability, and an absent response carry no
business meaning.

## Market lifecycle

`ListMarket` (`7`) opens a market with its ID, symbol, tick, lot,
minimum order size, risk limits and book capacities. The symbol is
zero-padded UTF-8, up to 24 bytes. Live listings support up to 1,000,000
order slots and 100,000 price levels per market. A listing takes effect
as `Active`. The venue defines assets and settlement outside Lightfin.

`SetMarketStatus` (`8`) targets an existing market. The allowed transitions
are `Active` to `Paused`, `Paused` to `Active`, and `Paused` to `Retired`.
Paused markets reject new orders and continue to accept cancellations of
resting orders. Retirement requires an empty book. The ID and symbol stay
reserved after retirement.

Both requests use the gateway's sequenced command stream and return
`CommittedMarketChanged` (`110`) with the market ID and resulting status
after commit. Market-specific rejections carry the market ID in `detail`.
A duplicate retry returns its original acknowledgement and WAL coordinate
within the command retention window.

## Public market-data exhaust

Public events use the same SBE framing followed by a stream epoch, packet
sequence, WAL sequence, and event index. The packet sequence is contiguous
within one publisher epoch. A jump signals missing frames. A new epoch
signals a publisher restart or leadership change. On either discontinuity,
resume recovery from the last applied WAL cursor in the same WAL history.

`(wal_sequence, event_index)` is the stable recovery coordinate. It avoids
false gaps when a rejection produces no public
event. Events are emitted only after their source WAL record is durable.

The feed contains trades, newly resting orders, cancellations, amendments,
`MarketListed` (`204`), and `MarketStatusChanged` (`205`). `MarketListed` carries the complete
definition of the newly active market. Both lifecycle messages have event index
zero and replay from the same committed record as live publication. UDP
multicast is best effort. Consumers recover over the [TCP recovery endpoint](#tcp-recovery).

`OrderAmended` (206) follows any trades from the same WAL record. Update
the existing order to the reported price and resting quantity. When
`priorityRetained` is false, remove its old entry and insert any remainder
at the tail of the new price level. A zero resting quantity removes the
order. The event also reports the original remaining quantity.

Bootstrap a public order book with a market snapshot. Use the market catalog
to discover definitions and statuses. When maintaining the catalog and books
together, apply replay to each projection strictly after its own snapshot
sequence.

Open the live socket before requesting the snapshot. Use the WAL sequence of
the first received live event as the handoff point. Replay through at least
that entire record, then skip buffered live events covered by the applied
cursor. Check packet continuity on subsequent live events. On a gap or new
epoch, repeat the handoff from the durable cursor.

## Private account state plane

The private feed is the durable source for a venue-owned balance and execution
projection. It contains account ids and must only be sent to trusted venue
infrastructure. Each event is one of:

- `VenueExecution` (305) reports one fill with both participants, the
  maker remainder, and a `fill_index` that matches the public trade index.
- `VenueOrderPlaced` (306) reports the venue-cleared placement outcome
  after the record's executions. It includes the command and order IDs,
  filled quantity, resting quantity, and disposition.
- `VenueOrderCancelled` (307) reports the command and order IDs and the
  quantity removed from the venue-cleared book.
- `VenueOrderAmended` (309) follows any replacement executions. It reports
  the command and order IDs, account, market, side, replacement price,
  original remaining quantity, replacement fills and remainder, and
  whether the replacement retained its priority.
- `CommandRejected` (308) reports the command ID and business rejection
  for a committed rejection. Use the command ID to look up the outgoing
  place, cancel, amend, or market action. Session errors are UDP responses.

Private frames carry `stream_epoch`, contiguous `packet_sequence`,
`wal_sequence`, `event_index`, and `event_count`. Every event with the same WAL
sequence is one ACID engine transition. A projection buffers all
`event_count` indexes and applies them in one database transaction with the
completed WAL cursor. Discard any partial live record before replaying from
that cursor.

Private live and replay events carry the same committed effects and durable
coordinates. Use an account snapshot to reconcile working orders at its
reported WAL sequence. Apply executions after the venue ledger's saved
cursor to recover balances and positions. If the cursor has expired, bridge
the gap from a retained execution archive or a reconciled venue checkpoint.
[Venue ledger recovery example](../../venue_rust_example/README.md#recover-the-venue-ledger)

## TCP recovery

Enable the recovery listener on a private address with
`lightfin --recovery-bind HOST:PORT`. A leader or follower serves its local
committed prefix. In a Raft cluster a follower can lag other nodes. Use the
returned WAL coordinates to decide when replay has reached the handoff
point. Snapshots and replay are served on recovery threads.

Open a TCP connection and send one `RecoveryRequest` (401) using the
[frame layout](#framing). Each response starts with one SBE frame. On
success it is followed by the number and type of frames declared below.
Read exactly those frames before accepting the response. A short response is
incomplete and can be retried from the last applied cursor. The server closes
the connection after responding. Recovery requests leave command sequences
and the WAL untouched.

Set `venueId` to the authorized gateway ID and `operation` to one of the
following values. Set unused fields to zero.

| Operation | Value | `subjectId` | `walSequence` | `eventIndex` | `maxRecords` |
| --- | ---: | --- | --- | --- | --- |
| `MarketSnapshot` | 1 | Market ID as a 16-bit value | Minimum snapshot sequence | 0 | 0 |
| `MarketCatalog` | 2 | 0 | Minimum snapshot sequence | 0 | 0 |
| `AccountSnapshot` | 3 | Account ID | Minimum snapshot sequence | 0 | 0 |
| `PublicReplay` | 4 | 0 | Cursor sequence | Cursor index | 1 through 128 |
| `PrivateReplay` | 5 | 0 | Cursor sequence | Cursor index | 1 through 128 |

### Snapshot responses

Pass zero as the minimum snapshot sequence to accept any committed point.
Each snapshot reports the exact WAL sequence represented by its rows.

| Response | Template | Following frames |
| --- | ---: | --- |
| `MarketSnapshot` | 411 | `bidCount` bids followed by `askCount` asks, each a `MarketSnapshotOrder` (421). Bids descend by price and asks ascend. Each price level is in FIFO order. Rows contain public order IDs, price, and remaining quantity. |
| `MarketCatalog` | 412 | `marketCount` frames of `MarketCatalogEntry` (422), ordered by market ID. Each gives the full definition and current status, including retired markets. |
| `AccountSnapshot` | 413 | `orderCount` frames of `AccountSnapshotOrder` (423) for the requested account, ordered by priority sequence and order ID. Rows give the order ID, market, side, price, remaining quantity, and WAL sequence where the order gained its current priority. |

### Replay responses

The cursor is the last applied `(walSequence, eventIndex)`. Use index
`4294967295` to mark a fully applied record, including a snapshot sequence.
`(0, 4294967295)` starts at the beginning of a retained history. For a
private projection, persist a completed-record cursor with the effects of
that record.

`ReplayPage` (414) is followed by `eventCount` public or private feed frames,
in WAL sequence and event-index order. These use the existing feed templates
with `streamEpoch` and `packetSequence` set to zero. Their WAL sequence and
event index are identical to live UDP.

The server scans up to `maxRecords` committed WAL records, counting the
cursor's record if the cursor is partway through it. The page ends on a
record boundary. `through` is the last sequence covered, and
`committedThrough` is the commit watermark captured for the page. Requests
caught up to the watermark return an empty page at that sequence. A page
can also be empty when its range contains no events for the requested feed.
Continue from `(through, 4294967295)` in both cases. Continue paging while
`through < committedThrough` or until a required live handoff sequence is
covered. When the node is behind the handoff sequence, wait or use another
node in the same WAL history.

### Recovery errors

`RecoveryError` (415) is a complete reply with no following frames.

| Code | Value | `watermark` |
| --- | ---: | --- |
| `InvalidRequest` | 1 | Zero. Check the template and request fields. A malformed length or truncated request can instead close the connection. |
| `Unauthorized` | 2 | Zero. Check the source IP, gateway ID, and required grant. |
| `UnknownMarket` | 3 | Zero. The requested market is absent at the served commit point. |
| `CursorAhead` | 4 | The node's captured commit sequence. Wait or retry against a node in the same history that has reached the requested sequence. |
| `CursorExpired` | 5 | First available WAL record. Resume at or after the completed record immediately preceding it. Bootstrap the public projection from fresh snapshots. Bridge private history with a retained archive or reconciled venue checkpoint. |
| `Unavailable` | 6 | Zero. Retry the request. The node may be starting, installing a checkpoint, or servicing another snapshot. |
