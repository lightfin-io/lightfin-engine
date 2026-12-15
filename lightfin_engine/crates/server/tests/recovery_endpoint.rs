use std::net::{SocketAddr, TcpListener, UdpSocket};
use std::process::{Child, Command};
use std::thread;
use std::time::{Duration, Instant};

use lightfin_venue_sdk::wire::{
    AccountEvent, OrderType, PlaceOrder, RecoveryCursor, RecoveryErrorCode, Request, Response,
    Side, TimeInForce,
};
use lightfin_venue_sdk::{Batch, Client, Error, RecoveryClient};

const SCALE: u64 = 100_000_000;
const IO: Duration = Duration::from_secs(2);

struct Voters(Vec<Child>);

impl Drop for Voters {
    fn drop(&mut self) {
        for process in &mut self.0 {
            let _ = process.kill();
            let _ = process.wait();
        }
    }
}

fn eventually<T>(mut sample: impl FnMut() -> Option<T>) -> T {
    let deadline = Instant::now() + Duration::from_secs(15);
    loop {
        if let Some(result) = sample() {
            return result;
        }
        assert!(
            Instant::now() < deadline,
            "cluster did not reach expected state"
        );
        thread::sleep(Duration::from_millis(20));
    }
}

#[test]
fn the_shipped_follower_serves_snapshots_and_record_bounded_replay() -> anyhow::Result<()> {
    let dir = tempfile::tempdir()?;
    let config = dir.path().join("venue.toml");
    std::fs::write(
        &config,
        r#"
venue_id = "recovery-endpoint-test"

[[gateway]]
venue_id = 7
source_ips = ["127.0.0.1"]
permissions = ["trading", "public_recovery"]

[[gateway]]
venue_id = 8
source_ips = ["127.0.0.1"]
permissions = ["private_recovery"]

[[gateway]]
venue_id = 9
source_ips = ["127.0.0.2"]
permissions = ["public_recovery", "private_recovery"]

[[market]]
id = 1
symbol = "BTC-USD"
tick_size = "0.01"
lot_size = "0.01"
min_order_size = "0.01"
max_orders = 16
max_price_levels = 16
"#,
    )?;
    // Reserve all ports together so voters never get overlapping addresses.
    let mut reserved_udp = Vec::new();
    let mut reserved_tcp = Vec::new();
    let mut endpoints = Vec::new();
    for _ in 0..3 {
        let cmd = UdpSocket::bind("127.0.0.1:0")?;
        let repl = TcpListener::bind("127.0.0.1:0")?;
        let recovery = TcpListener::bind("127.0.0.1:0")?;
        endpoints.push((
            cmd.local_addr()?,
            repl.local_addr()?,
            recovery.local_addr()?,
        ));
        reserved_udp.push(cmd);
        reserved_tcp.extend([repl, recovery]);
    }
    drop((reserved_udp, reserved_tcp));

    let mut voters = Voters(Vec::new());
    for (index, (cmd, repl, recovery)) in endpoints.iter().enumerate() {
        let mut process = Command::new(env!("CARGO_BIN_EXE_lightfin"));
        process
            .arg("--config")
            .arg(&config)
            .arg("--data-dir")
            .arg(dir.path().join(index.to_string()))
            .args([
                "--node-id",
                &(index + 1).to_string(),
                "--bind",
                &cmd.to_string(),
                "--repl-bind",
                &repl.to_string(),
                "--recovery-bind",
                &recovery.to_string(),
                "--checkpoint-secs",
                "0",
            ])
            .env("RUST_LOG", "warn");
        for (peer_index, (peer_cmd, peer_repl, _)) in endpoints.iter().enumerate() {
            if peer_index != index {
                process.args([
                    "--peer",
                    &format!("{}={peer_repl}@{peer_cmd}", peer_index + 1),
                ]);
            }
        }
        voters.0.push(process.spawn()?);
    }

    let commands: Vec<SocketAddr> = endpoints.iter().map(|(cmd, _, _)| *cmd).collect();
    let mut client = Client::connect(&commands)?;
    let leader = eventually(|| {
        let health = client.health(Duration::from_millis(200)).ok()?;
        (health.ready && health.leader_id != 0).then(|| health.leader_id as usize - 1)
    });
    let follower = (leader + 1) % endpoints.len();
    let mut follower_commands = Client::connect(&[commands[follower]])?;
    let health = follower_commands.health(IO)?;
    assert!(!health.is_leader);
    assert_eq!(health.leader_id, (leader + 1) as u64);
    let recovery = endpoints[follower].2;
    let public = RecoveryClient::new(recovery, 7, IO);
    let private = RecoveryClient::new(recovery, 8, IO);
    let wrong_source = RecoveryClient::new(recovery, 9, IO);

    let price = 100 * SCALE;
    let place = |sequence, account_id, side, quantity| {
        Request::Place(PlaceOrder {
            order_sequence: sequence,
            account_id,
            market_id: 1,
            side,
            order_type: OrderType::Limit,
            time_in_force: TimeInForce::GoodTilCancelled,
            price,
            quantity,
            post_only: false,
            self_trade_prevention: false,
        })
    };
    let mut batch = Batch::new(7, 1);
    batch.push(place(1, 21, Side::Sell, 3 * SCALE))?;
    batch.push(place(2, 21, Side::Sell, SCALE))?;
    batch.push(place(3, 42, Side::Buy, SCALE))?;
    let replies = client.exchange(batch.as_bytes(), IO)?;
    let indexes: Vec<_> = replies
        .iter()
        .map(|reply| match reply.message {
            Response::Committed { wal_sequence, .. } => wal_sequence,
            other => panic!("expected a committed order, got {other:?}"),
        })
        .collect();
    let fill = indexes[2];

    let market = eventually(|| public.market_snapshot(1, fill).ok());
    assert_eq!(market.wal_sequence, fill);
    assert!(market.bids.is_empty());
    assert_eq!(
        market
            .asks
            .iter()
            .map(|order| (order.order_sequence, order.quantity))
            .collect::<Vec<_>>(),
        [(1, 2 * SCALE), (2, SCALE)]
    );
    let catalog = public.market_catalog(fill)?;
    assert_eq!(catalog.wal_sequence, fill);
    assert_eq!(catalog.markets.len(), 1);
    assert_eq!(catalog.markets[0].0.market_id, 1);
    let seller = private.account_snapshot(21, fill)?;
    assert_eq!(seller.wal_sequence, fill);
    assert_eq!(seller.open_orders[0].order, market.asks[0]);
    assert_eq!(seller.open_orders[0].priority_sequence, indexes[0]);
    assert_eq!(seller.open_orders[1].order, market.asks[1]);
    assert!(private.account_snapshot(42, fill)?.open_orders.is_empty());

    assert!(matches!(
        public.account_snapshot(21, 0),
        Err(Error::RecoveryRefused {
            code: RecoveryErrorCode::Unauthorized,
            watermark: 0,
        })
    ));
    assert!(matches!(
        public.replay_private(RecoveryCursor::after_record(0), 1),
        Err(Error::RecoveryRefused {
            code: RecoveryErrorCode::Unauthorized,
            ..
        })
    ));
    assert!(matches!(
        private.market_catalog(0),
        Err(Error::RecoveryRefused {
            code: RecoveryErrorCode::Unauthorized,
            ..
        })
    ));
    assert!(matches!(
        wrong_source.market_catalog(0),
        Err(Error::RecoveryRefused {
            code: RecoveryErrorCode::Unauthorized,
            ..
        })
    ));
    assert!(matches!(
        public.market_snapshot(99, 0),
        Err(Error::RecoveryRefused {
            code: RecoveryErrorCode::UnknownMarket,
            ..
        })
    ));
    assert!(matches!(public.market_catalog(fill + 1),
        Err(Error::RecoveryRefused { code: RecoveryErrorCode::CursorAhead, watermark }) if watermark == fill));
    assert!(
        matches!(public.replay_public(RecoveryCursor::after_record(fill + 1), 1),
        Err(Error::RecoveryRefused { code: RecoveryErrorCode::CursorAhead, watermark }) if watermark == fill)
    );
    assert!(matches!(
        public.replay_public(RecoveryCursor::after_record(0), 0),
        Err(Error::RecoveryRefused {
            code: RecoveryErrorCode::InvalidRequest,
            ..
        })
    ));

    let empty = public.replay_public(RecoveryCursor::after_record(0), 1)?;
    assert_eq!(empty.through, 1);
    assert_eq!(empty.committed_through, fill);
    assert!(empty.events.is_empty());
    let ask = public.replay_public(RecoveryCursor::after_record(indexes[0]), 1)?;
    assert_eq!(ask.through, indexes[1]);
    assert_eq!(ask.events.len(), 1);
    let trade = public.replay_public(ask.next_cursor(), 1)?;
    assert_eq!(trade.through, fill);
    assert_eq!(trade.events.len(), 1);
    assert_eq!(trade.events[0].wal_sequence, fill);
    let full = private.replay_private(ask.next_cursor(), 1)?;
    assert_eq!(full.events.len(), 2);
    assert!(matches!(
        full.events[0].event,
        AccountEvent::VenueExecution { .. }
    ));
    assert_eq!(full.events[0].event_count, 2);
    let partial = private.replay_private(RecoveryCursor::after_event(fill, 0), 1)?;
    assert_eq!(partial.through, fill);
    assert_eq!(partial.events, full.events[1..]);
    let caught_up = private.replay_private(partial.next_cursor(), 1)?;
    assert_eq!(caught_up.through, fill);
    assert!(caught_up.events.is_empty());
    Ok(())
}
