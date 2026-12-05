//! The index price a reduction limits its orders by (ADR 0009, amendment of 2026-12-05): the
//! program's reading of Phoenix's perp asset map (`venues::phoenix::asset_map`) and its median
//! of the oracles' prices (`venues::phoenix::reduce::index_price`), against Hawkeye's `ViewBbo`
//! on Phoenix's mainnet programs. The view is the reference. It costs about 300,000 compute
//! units a market, which is why the program does not call it.
//!
//! The cases write a market's oracles into its entry of the map, at the program's offsets, and
//! ask both: an offset the program misreads shows as an index the view does not report, and
//! each case's index is also the one its prices give, so that a write that missed cannot pass
//! as an agreement on the snapshot's prices. Where too few prices are fresh, the view takes
//! the median of every price written, stale ones included; the program refuses.
//!
//! Like the other fork tests, these need the mainnet snapshot (`make fork-test`).
#![allow(
    clippy::unwrap_used,
    clippy::expect_used,
    clippy::panic,
    clippy::arithmetic_side_effects,
    clippy::indexing_slicing,
    missing_docs
)]

mod common;

use ballast_fork::{Fork, PhoenixMarket};
use ballast_program::venues::phoenix::PhoenixError;
use ballast_program::venues::phoenix::asset_map::{
    AssetMap, DIVERGENCE_SCORES_AT, ENTRIES_AT, ENTRIES_USED, ENTRY_LEN, MAX_ORACLES,
    ORACLE_DATA_LEN, ORACLE_PRICE_LEN, ORACLE_PRICES_AT, ORDERBOOK, Oracles, QUORUM_AT,
    STALE_THRESHOLD,
};
use ballast_program::venues::phoenix::reduce::{INDEX_PRICE_MAX_AGE_SLOTS, index_price};
use common::fork;

/// The perp asset map, by its name in `fork/accounts.toml`.
const ASSET_MAP: &str = "phoenix.perp_asset_map";
/// The markets a Ballast account pins on the snapshot, in its configuration's order.
const MARKETS: [&str; 3] = ["SOL", "ETH", "BTC"];
/// The market the cases write: its oracles had five prices on the snapshot.
const CASES_ON: &str = "SOL";
/// The size of an oracle's address, with which its data opens, before its divergence score.
const ORACLE_ADDRESS_LEN: usize = 32;
/// Phoenix's stale threshold on the snapshot, in slots.
const THRESHOLD: u64 = 50;
/// How old a price one slot past the snapshot's threshold is.
const STALE: i64 = 51;
/// How old a price fresh by a threshold of 100 slots, but not by the program's, is.
const LATE: i64 = 60;
const _: () = assert!(STALE.unsigned_abs() == THRESHOLD + 1);
const _: () = assert!(INDEX_PRICE_MAX_AGE_SLOTS < LATE.unsigned_abs());

/// What a case writes for one oracle: how many slots before the clock's it wrote its price
/// (negative for after), the price in ticks, and Phoenix's divergence score of the oracle.
#[derive(Clone, Copy, Debug)]
struct Wrote {
    age: i64,
    ticks: u64,
    score: u8,
}

/// A price `ticks` written `age` slots ago, by an oracle Phoenix does not score divergent.
const fn at(age: i64, ticks: u64) -> Wrote {
    Wrote {
        age,
        ticks,
        score: 0,
    }
}

/// A market's oracles as a case writes them.
#[derive(Debug)]
struct Case {
    name: &'static str,
    oracles: [Wrote; MAX_ORACLES],
    stale_threshold: u64,
    quorum: u8,
}

impl Case {
    /// Five oracles under the snapshot's threshold and a quorum of one.
    const fn new(name: &'static str, oracles: [Wrote; MAX_ORACLES]) -> Self {
        Self {
            name,
            oracles,
            stale_threshold: THRESHOLD,
            quorum: 1,
        }
    }

    const fn threshold(self, stale_threshold: u64) -> Self {
        Self {
            stale_threshold,
            ..self
        }
    }

    const fn quorum(self, quorum: u8) -> Self {
        Self { quorum, ..self }
    }
}

/// A fork whose markets' price states are at the clock's slot, as Phoenix's keepers keep them.
fn restamped() -> Fork {
    let mut fork = fork();
    fork.phoenix().restamp().unwrap();
    fork
}

/// `market`'s oracles, as the program reads them from the fork's map.
fn read(fork: &Fork, market: &PhoenixMarket) -> Oracles {
    let account = fork.account(&fork.address(ASSET_MAP).unwrap()).unwrap();
    AssetMap::new(&account.data)
        .unwrap()
        .oracles(&market.orderbook.to_bytes(), market.asset_id)
        .unwrap()
        .unwrap_or_else(|| panic!("the map has no entry for {}", market.symbol))
}

/// Hawkeye's index price of `market`, in ticks.
fn hawkeye(fork: &mut Fork, market: &PhoenixMarket) -> u64 {
    fork.phoenix().bbo(market).unwrap().index_price_ticks
}

/// Where `market`'s entry starts in the map's `data`: the entry in use with its order book.
fn entry_of(data: &[u8], market: &PhoenixMarket) -> usize {
    let used = u32::from_le_bytes(data[ENTRIES_USED].try_into().unwrap());
    (0..usize::try_from(used).unwrap())
        .map(|entry| ENTRIES_AT + entry * ENTRY_LEN)
        .find(|start| {
            data[start + ORDERBOOK.start..start + ORDERBOOK.end] == market.orderbook.to_bytes()
        })
        .unwrap_or_else(|| panic!("no entry holds the order book of {}", market.symbol))
}

/// Writes `case` into `market`'s entry of the fork's map, at the program's offsets: each
/// oracle's price, the slot it was written in and its divergence score, then the stale
/// threshold and the quorum. `edit` then changes the entry's bytes further.
fn write(fork: &mut Fork, market: &PhoenixMarket, case: &Case, edit: impl FnOnce(&mut [u8])) {
    let now = fork.clock().slot;
    let address = fork.address(ASSET_MAP).unwrap();
    let mut account = fork.account(&address).unwrap();
    let start = entry_of(&account.data, market);
    let entry = &mut account.data[start..start + ENTRY_LEN];
    for (oracle, wrote) in case.oracles.iter().enumerate() {
        let price = ORACLE_PRICES_AT + oracle * ORACLE_PRICE_LEN;
        let slot = now.checked_add_signed(-wrote.age).unwrap();
        entry[price..price + 8].copy_from_slice(&slot.to_le_bytes());
        entry[price + 8..price + 16].copy_from_slice(&wrote.ticks.to_le_bytes());
        entry[DIVERGENCE_SCORES_AT + oracle * ORACLE_DATA_LEN] = wrote.score;
    }
    entry[STALE_THRESHOLD].copy_from_slice(&case.stale_threshold.to_le_bytes());
    entry[QUORUM_AT] = case.quorum;
    edit(entry);
    fork.set_account(address, account).unwrap();
}

/// The median of `ticks`: the middle one, or the mean of the middle two, rounded down.
fn median(mut ticks: Vec<u64>) -> u64 {
    ticks.sort_unstable();
    let middle = ticks.len() / 2;
    if ticks.len() % 2 == 1 {
        ticks[middle]
    } else {
        ticks[middle - 1].midpoint(ticks[middle])
    }
}

/// Oracles as a case writes them, each with the index Hawkeye and the program both form of
/// them.
const COUNTED: [(Case, u64); 9] = [
    (
        Case::new(
            "five fresh prices, out of order",
            [
                at(0, 7_040),
                at(1, 7_000),
                at(2, 7_030),
                at(3, 7_010),
                at(4, 7_020),
            ],
        ),
        7_020,
    ),
    (
        Case::new(
            "outliers move the median by one place each",
            [
                at(0, 1),
                at(0, 7_000),
                at(0, 7_010),
                at(0, 7_020),
                at(0, 1_000_000),
            ],
        ),
        7_010,
    ),
    (
        Case::new(
            "a stale price leaves four: the mean of the middle two, rounded down",
            [
                at(0, 7_000),
                at(0, 7_011),
                at(0, 7_020),
                at(0, 7_100),
                at(STALE, 1),
            ],
        ),
        7_015,
    ),
    (
        Case::new(
            "a price as old as the threshold counts",
            [
                at(50, 7_000),
                at(50, 7_010),
                at(50, 7_020),
                at(STALE, 1),
                at(STALE, 2),
            ],
        ),
        7_010,
    ),
    (
        Case::new(
            "Phoenix's own threshold, under the program's",
            [
                at(0, 7_000),
                at(20, 7_010),
                at(10, 7_005),
                at(21, 1),
                at(40, 2),
            ],
        )
        .threshold(20),
        7_005,
    ),
    (
        Case::new(
            "an oracle scored divergent does not count, whatever its score",
            [
                at(0, 7_000),
                at(0, 7_010),
                Wrote {
                    score: 1,
                    ..at(0, 1)
                },
                Wrote {
                    score: 255,
                    ..at(0, 2)
                },
                at(0, 7_020),
            ],
        ),
        7_010,
    ),
    (
        Case::new(
            "a price never written does not count",
            [at(0, 0), at(0, 7_000), at(0, 0), at(0, 7_010), at(0, 7_020)],
        ),
        7_010,
    ),
    (
        Case::new(
            "a price stamped after the clock's slot counts",
            [
                at(-5, 7_000),
                at(0, 7_010),
                at(0, 7_020),
                at(STALE, 1),
                at(STALE, 2),
            ],
        ),
        7_010,
    ),
    (
        Case::new(
            "Phoenix's quorum, met",
            [
                at(0, 7_000),
                at(0, 7_010),
                at(0, 7_020),
                at(STALE, 1),
                at(STALE, 2),
            ],
        )
        .quorum(3),
        7_010,
    ),
];

/// Oracles too few of which are fresh: Hawkeye forms the index of every price written,
/// stale ones included, and the program refuses.
const FALLBACK: [Case; 3] = [
    Case::new(
        "every price stale",
        [
            at(STALE, 7_000),
            at(60, 7_010),
            at(70, 7_020),
            at(80, 7_030),
            at(90, 7_040),
        ],
    ),
    Case::new(
        "fewer fresh prices than Phoenix's quorum",
        [
            at(0, 7_000),
            at(0, 7_010),
            at(STALE, 7_020),
            at(STALE, 7_030),
            at(STALE, 7_040),
        ],
    )
    .quorum(3),
    // Phoenix may raise its threshold; the program keeps its own.
    Case::new(
        "fresh by a threshold above the program's",
        [
            at(LATE, 7_000),
            at(LATE, 7_010),
            at(LATE, 7_020),
            at(LATE, 7_030),
            at(LATE, 7_040),
        ],
    )
    .threshold(100),
];

/// Threat: T-27, T-38.
#[test]
#[ignore = "needs the mainnet snapshot: make fork-test"]
fn the_index_is_hawkeyes_on_every_pinned_market() {
    let mut fork = restamped();
    let slot = fork.clock().slot;
    for symbol in MARKETS {
        let market = fork.phoenix().market(symbol).unwrap();
        let oracles = read(&fork, &market);
        let view = hawkeye(&mut fork, &market);
        let written: Vec<u64> = oracles.prices.iter().map(|price| price.ticks).collect();
        println!(
            "{symbol}: index {view} ticks of the oracles' {written:?}, stale after {} slots, \
             quorum {}",
            oracles.stale_threshold, oracles.quorum
        );
        assert_eq!(
            index_price(&oracles, slot),
            Ok(view),
            "{symbol}: {oracles:#?}"
        );
    }
}

/// Threat: T-27, T-37, T-38.
#[test]
#[ignore = "needs the mainnet snapshot: make fork-test"]
fn the_index_counts_the_prices_hawkeye_counts() {
    let mut fork = restamped();
    let slot = fork.clock().slot;
    let market = fork.phoenix().market(CASES_ON).unwrap();
    for (case, index) in &COUNTED {
        let mut fork = fork.clone();
        write(&mut fork, &market, case, |_| ());
        let oracles = read(&fork, &market);
        assert_eq!(hawkeye(&mut fork, &market), *index, "{}", case.name);
        assert_eq!(index_price(&oracles, slot), Ok(*index), "{}", case.name);
    }

    // The program does not read an oracle's address, nor does Hawkeye count by it.
    let case = Case::new(
        "an oracle without an address",
        [
            at(0, 7_000),
            at(0, 7_010),
            at(0, 7_020),
            at(0, 7_030),
            at(0, 7_040),
        ],
    );
    let address = DIVERGENCE_SCORES_AT - ORACLE_ADDRESS_LEN;
    write(&mut fork, &market, &case, |entry| {
        entry[address..address + ORACLE_ADDRESS_LEN].fill(0);
    });
    let oracles = read(&fork, &market);
    assert_eq!(hawkeye(&mut fork, &market), 7_020, "{}", case.name);
    assert_eq!(index_price(&oracles, slot), Ok(7_020), "{}", case.name);
}

/// Threat: T-27, T-37.
#[test]
#[ignore = "needs the mainnet snapshot: make fork-test"]
fn the_program_refuses_where_hawkeye_falls_back_to_stale_prices() {
    let mut fork = restamped();
    let slot = fork.clock().slot;
    let market = fork.phoenix().market(CASES_ON).unwrap();
    for case in &FALLBACK {
        let mut fork = fork.clone();
        write(&mut fork, &market, case, |_| ());
        let written = case.oracles.iter().map(|wrote| wrote.ticks).collect();
        assert_eq!(
            hawkeye(&mut fork, &market),
            median(written),
            "{}",
            case.name
        );
        assert_eq!(
            index_price(&read(&fork, &market), slot),
            Err(PhoenixError::IndexPriceUnavailable),
            "{}",
            case.name
        );
    }
}
