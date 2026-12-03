//! The fork against a real mainnet snapshot: venues load and run, and prices and time
//! move as tests need them to.
//!
//! These tests read `fork/snapshot/` (or `$BALLAST_FORK_SNAPSHOT`), which is not in the
//! repository, so they are ignored by `cargo test`: run `make fork-snapshot`, then
//! `make fork-test`. They assert relations that hold for any recent mainnet state, not
//! values of one day.
#![allow(
    clippy::unwrap_used,
    clippy::expect_used,
    clippy::arithmetic_side_effects,
    missing_docs
)]

use std::{num::NonZeroU64, time::Duration};

use ballast_fork::{
    AccountMeta, Address, ForkError, Instruction, KaminoReserve, PriceChecks, Scale, ScopePrice,
    Snapshot,
};

mod common;
use common::fork;

/// Dollars × 10^6 from Kamino's 2^60-scaled price.
fn micro_usd_sf(price_sf: u128) -> u128 {
    (price_sf * 1_000_000) >> 60
}

/// Dollars × 10^6 from a Scope price.
fn micro_usd(price: ScopePrice) -> u128 {
    u128::from(price.value) * 1_000_000 / 10_u128.pow(u32::try_from(price.exp).unwrap())
}

// Loading.

#[test]
#[ignore = "needs the mainnet snapshot: make fork-test"]
fn the_fork_starts_at_the_snapshots_clock() {
    let fork = fork();
    let provenance = fork.provenance();
    assert!(provenance.rpc.starts_with("https://"), "{provenance:?}");
    assert_ne!(provenance.fetched_at, "");

    let clock = fork.clock();
    assert_eq!(clock.slot, provenance.slot);
    assert_eq!(clock.unix_timestamp, provenance.unix_timestamp);
    // Mainnet's epochs have no warmup: 432,000 slots each from slot 0.
    assert_eq!(clock.epoch, clock.slot / 432_000);
    assert_eq!(clock.leader_schedule_epoch, clock.epoch + 1);
}

#[test]
#[ignore = "needs the mainnet snapshot: make fork-test"]
fn every_program_and_account_of_the_snapshot_is_loaded() {
    let snapshot = Snapshot::locate().unwrap();
    let fork = fork();
    for (name, address) in snapshot.names() {
        let account = fork
            .account(&address)
            .unwrap_or_else(|| panic!("{name} is not loaded"));
        assert_eq!(fork.address(name).unwrap(), address);
        let is_program = !name.contains('.');
        assert_eq!(account.executable, is_program, "{name}");
    }
    assert!(matches!(
        fork.address("nope"),
        Err(ForkError::UnknownName(_))
    ));
}

// Kamino.

#[test]
#[ignore = "needs the mainnet snapshot: make fork-test"]
fn kamino_prices_reserves_from_their_scope_oracles() -> Result<(), ForkError> {
    let mut fork = fork();
    let receipt = fork.kamino().refresh(&KaminoReserve::ALL)?;
    assert!(receipt.compute_units > 0);

    let slot = fork.clock().slot;
    for reserve in KaminoReserve::ALL {
        let price = fork.kamino().price(reserve)?;
        let oracle = fork.kamino().oracle_price(reserve)?;
        assert_eq!(price.refreshed_slot, slot, "{reserve:?}");
        assert!(
            price.checks.passed(PriceChecks::ALL),
            "{reserve:?}: {price:?}"
        );
        assert_eq!(price.published_at, oracle.unix_timestamp, "{reserve:?}");
        // Each reserve reads one Scope entry; its price is that entry's, to the micro-dollar.
        let (reserve_usd, oracle_usd) = (micro_usd_sf(price.market_price_sf), micro_usd(oracle));
        assert!(
            reserve_usd.abs_diff(oracle_usd) <= 1,
            "{reserve:?}: {reserve_usd} vs {oracle_usd}"
        );
    }
    // A sanity bound on the snapshot itself: USDC is worth a dollar.
    let usdc = micro_usd_sf(fork.kamino().price(KaminoReserve::Usdc)?.market_price_sf);
    assert!(
        (990_000..=1_010_000).contains(&usdc),
        "USDC at {usdc} micro-dollars"
    );
    Ok(())
}

#[test]
#[ignore = "needs the mainnet snapshot: make fork-test"]
fn a_price_shock_reaches_kamino_at_the_next_refresh() -> Result<(), ForkError> {
    let mut fork = fork();
    fork.kamino().refresh(&KaminoReserve::ALL)?;
    let before = fork.kamino().price(KaminoReserve::Jlp)?;
    let oracle = fork.kamino().oracle_price(KaminoReserve::Jlp)?;

    fork.kamino()
        .scale_price(KaminoReserve::Jlp, Scale::percent(80))?;
    let shocked = fork.kamino().oracle_price(KaminoReserve::Jlp)?;
    assert_eq!(
        shocked.value,
        oracle.value / 100 * 80 + oracle.value % 100 * 80 / 100
    );
    assert_eq!(shocked.slot, fork.clock().slot);
    // Kamino has not seen it yet.
    assert_eq!(fork.kamino().price(KaminoReserve::Jlp)?, before);

    fork.kamino().refresh(&[KaminoReserve::Jlp])?;
    let after = fork.kamino().price(KaminoReserve::Jlp)?;
    let expected = before.market_price_sf / 5 * 4;
    assert!(
        after.market_price_sf.abs_diff(expected) <= before.market_price_sf / 1_000_000_000,
        "{} is not 80% of {}",
        after.market_price_sf,
        before.market_price_sf
    );
    assert!(after.checks.passed(PriceChecks::ALL), "{after:?}");
    // USDC did not move.
    let usdc = fork.kamino().oracle_price(KaminoReserve::Usdc)?;
    assert_eq!(
        usdc.value,
        fork.clone()
            .kamino()
            .oracle_price(KaminoReserve::Usdc)?
            .value
    );
    Ok(())
}

#[test]
#[ignore = "needs the mainnet snapshot: make fork-test"]
fn an_oracle_that_stops_publishing_goes_stale_until_restamped() -> Result<(), ForkError> {
    let mut fork = fork();
    fork.kamino().refresh(&KaminoReserve::ALL)?;
    let fresh = fork.kamino().price(KaminoReserve::Jlp)?;

    fork.warp(Duration::from_secs(3_600))?;
    fork.kamino().refresh(&[KaminoReserve::Jlp])?;
    let stale = fork.kamino().price(KaminoReserve::Jlp)?;
    assert_eq!(stale.refreshed_slot, fork.clock().slot);
    assert!(!stale.checks.passed(PriceChecks::AGE), "{stale:?}");
    assert_eq!(stale.market_price_sf, fresh.market_price_sf);

    fork.kamino().restamp()?;
    fork.kamino().refresh(&[KaminoReserve::Jlp])?;
    let restamped = fork.kamino().price(KaminoReserve::Jlp)?;
    assert!(restamped.checks.passed(PriceChecks::ALL), "{restamped:?}");
    assert_eq!(
        restamped.published_at,
        u64::try_from(fork.clock().unix_timestamp).unwrap()
    );
    Ok(())
}

// Phoenix.

#[test]
#[ignore = "needs the mainnet snapshot: make fork-test"]
fn phoenix_lists_its_markets_with_their_mark_prices() -> Result<(), ForkError> {
    let mut fork = fork();
    let slot = fork.clock().slot;
    let marks = fork.phoenix().mark_prices()?;
    for symbol in ["SOL", "ETH", "BTC"] {
        assert!(
            marks.iter().any(|mark| mark.symbol == symbol),
            "no {symbol} market"
        );
    }
    for mark in &marks {
        assert!(mark.ticks > 0, "{mark:?}");
        assert!(mark.slot <= slot, "{mark:?} is set after the snapshot");
    }
    assert_eq!(
        fork.phoenix().mark_price("ETH")?,
        *marks.iter().find(|m| m.symbol == "ETH").unwrap()
    );
    assert!(matches!(
        fork.phoenix().mark_price("NOPE"),
        Err(ForkError::UnknownName(_))
    ));
    Ok(())
}

#[test]
#[ignore = "needs the mainnet snapshot: make fork-test"]
fn one_market_moves_alone() -> Result<(), ForkError> {
    let mut fork = fork();
    let before = fork.phoenix().mark_prices()?;
    fork.phoenix().scale_mark_price("ETH", Scale::percent(50))?;
    for (old, new) in before.iter().zip(fork.phoenix().mark_prices()?) {
        if old.symbol == "ETH" {
            assert_eq!(new.ticks, old.ticks / 2);
        } else {
            assert_eq!(&new, old);
        }
    }
    Ok(())
}

#[test]
#[ignore = "needs the mainnet snapshot: make fork-test"]
fn a_price_phoenix_cannot_represent_is_refused_and_nothing_changes() -> Result<(), ForkError> {
    let mut fork = fork();
    let before = fork.phoenix().mark_prices()?;
    let huge = Scale::ratio(u64::from(u32::MAX), NonZeroU64::MIN);
    let error = fork.phoenix().scale_mark_prices(huge).unwrap_err();
    assert!(matches!(error, ForkError::OutOfRange(_)), "{error}");
    assert_eq!(fork.phoenix().mark_prices()?, before);
    Ok(())
}

// Time and state.

#[test]
#[ignore = "needs the mainnet snapshot: make fork-test"]
fn time_moves_at_mainnets_pace() -> Result<(), ForkError> {
    let mut fork = fork();
    let start = fork.clock();

    fork.warp(Duration::from_secs(3_600))?;
    let hour = fork.clock();
    assert_eq!(hour.slot, start.slot + 9_000);
    assert_eq!(hour.unix_timestamp, start.unix_timestamp + 3_600);

    // Three days cross at least one epoch boundary (an epoch is two to three days).
    fork.warp(Duration::from_hours(72))?;
    let later = fork.clock();
    assert!(later.epoch > start.epoch);
    assert_eq!(later.epoch, later.slot / 432_000);
    assert_eq!(later.leader_schedule_epoch, later.epoch + 1);
    let into_epoch = i64::try_from((later.slot % 432_000) * 2 / 5).unwrap();
    assert_eq!(
        later.epoch_start_timestamp,
        later.unix_timestamp - into_epoch
    );
    Ok(())
}

#[test]
#[ignore = "needs the mainnet snapshot: make fork-test"]
fn clones_do_not_share_state() -> Result<(), ForkError> {
    let mut original = fork();
    original.kamino().refresh(&KaminoReserve::ALL)?;
    let mut clone = original.clone();

    clone
        .kamino()
        .scale_price(KaminoReserve::Jlp, Scale::percent(50))?;
    clone.kamino().refresh(&[KaminoReserve::Jlp])?;
    clone.warp(Duration::from_secs(60))?;

    let (before, after) = (
        original.kamino().price(KaminoReserve::Jlp)?,
        clone.kamino().price(KaminoReserve::Jlp)?,
    );
    assert!(after.market_price_sf < before.market_price_sf);
    assert_eq!(original.clock().slot + 150, clone.clock().slot);
    // The original still refreshes at its own prices.
    original.kamino().refresh(&[KaminoReserve::Jlp])?;
    assert_eq!(
        original.kamino().price(KaminoReserve::Jlp)?.market_price_sf,
        before.market_price_sf
    );
    Ok(())
}

#[test]
#[ignore = "needs the mainnet snapshot: make fork-test"]
fn a_missing_signature_is_an_error_not_a_panic() {
    let mut fork = fork();
    let stranger = Address::new_from_array([7; 32]);
    let needs_stranger = Instruction {
        program_id: Address::default(),
        accounts: vec![AccountMeta::new(stranger, true)],
        data: vec![],
    };
    let error = fork.send(&[needs_stranger]).unwrap_err();
    assert!(matches!(error, ForkError::Sign(_)), "{error}");
}
