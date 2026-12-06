//! Trader accounts on Phoenix on the fork, as Ballast's will be: registered and activated,
//! funded with USDC through Ember, trading, withdrawing at once or through the withdraw
//! queue, and liquidated when the price moves against them.
//!
//! Like the other fork tests, these need the mainnet snapshot (`make fork-test`) and
//! assert relations that hold for any recent mainnet state: positions are sized from the
//! trader's collateral and the mark price, and price shocks found from Phoenix's own risk
//! tiers.
#![allow(
    clippy::unwrap_used,
    clippy::expect_used,
    clippy::panic,
    clippy::arithmetic_side_effects,
    missing_docs
)]

use std::{num::NonZeroU64, time::Duration};

use ballast_fork::{
    Address, Fork, ForkError, Keypair, PhoenixTrader, Scale, Signer as _, Withdrawal, keypair,
    phoenix::{Side, TraderCapabilityFlags},
};
use phoenix_rise_math::RiskTier;

mod common;
use common::fork;

/// One dollar in quote lots, Phoenix's unit of collateral: one USDC in its smallest unit.
const DOLLAR: u64 = 1_000_000;
/// What a trader deposits.
const DEPOSIT: u64 = 1_000 * DOLLAR;
/// The market the tests trade: it hedges JLP's ETH.
const ETH: &str = "ETH";
/// Basis points.
const BPS: u64 = 10_000;
/// The market whose book holds the most resting orders on recent snapshots: SOL.
const SOL: &str = "SOL";
/// How old an oracle price may be for Phoenix to value positions on it, in slots, on mainnet.
const STALE_AFTER_SLOTS: u64 = 50;
/// What Phoenix logs when its exchange is halted (error 8193,
/// `ExchangeStateDisallowsAction`).
const EXCHANGE_HALTED: &str = "Global configuration must be active";

fn mints(fork: &Fork) -> (Address, Address) {
    (
        fork.address("tokens.usdc_mint").unwrap(),
        fork.address("phoenix.collateral_mint").unwrap(),
    )
}

/// A trader of `name`: registered, activated, and funded with `usdc` of USDC.
fn funded_trader(fork: &mut Fork, name: &str, usdc: u64) -> (Keypair, PhoenixTrader) {
    let authority = keypair(name);
    let (usdc_mint, _) = mints(fork);
    fork.set_token_balance(&authority.pubkey(), &usdc_mint, usdc)
        .unwrap();
    let trader = fork.phoenix().register(authority.pubkey()).unwrap();
    fork.phoenix().activate(&trader).unwrap();
    fork.phoenix()
        .deposit_usdc(&trader, &authority, usdc)
        .unwrap();
    (authority, trader)
}

/// The base lots of `symbol` worth `leverage` times the trader's collateral at the mark
/// price.
fn lots_for(fork: &mut Fork, trader: &PhoenixTrader, symbol: &str, leverage: u64) -> u64 {
    let collateral = u64::try_from(fork.phoenix().collateral(trader).unwrap()).unwrap();
    let market = fork.phoenix().market(symbol).unwrap();
    let mark = fork.phoenix().mark_price(symbol).unwrap();
    collateral * leverage / (mark.ticks * market.tick_size)
}

/// A trader of `name` with `DEPOSIT` and a short in ETH of `leverage` times it.
fn short_trader(fork: &mut Fork, name: &str, leverage: u64) -> (Keypair, PhoenixTrader) {
    let (authority, trader) = funded_trader(fork, name, DEPOSIT);
    let lots = lots_for(fork, &trader, ETH, leverage);
    fork.phoenix()
        .market_order(&trader, &authority, ETH, Side::Ask, lots)
        .unwrap();
    (authority, trader)
}

fn risk_tier(fork: &mut Fork, trader: &PhoenixTrader) -> u8 {
    fork.phoenix().margin(trader.address).unwrap().risk_tier
}

/// The smallest rise of `symbol`'s mark price, to a basis point, at which Phoenix puts the
/// trader in `tier` or a riskier one: the trader must be short.
fn rise_to(fork: &Fork, trader: &PhoenixTrader, symbol: &str, tier: RiskTier) -> Scale {
    let scale = |bps: u64| Scale::ratio(bps, NonZeroU64::new(BPS).unwrap());
    let reaches = |bps: u64| {
        let mut shocked = fork.clone();
        shocked
            .phoenix()
            .scale_mark_price(symbol, scale(bps))
            .unwrap();
        risk_tier(&mut shocked, trader) >= tier as u8
    };
    // Bisect between the price now and twice it.
    let (mut below, mut at) = (BPS, 2 * BPS);
    assert!(!reaches(below), "the trader is already in {tier:?}");
    assert!(
        reaches(at),
        "a doubled price does not put the trader in {tier:?}"
    );
    while at - below > 1 {
        let middle = below.midpoint(at);
        if reaches(middle) {
            at = middle;
        } else {
            below = middle;
        }
    }
    scale(at)
}

/// The asks resting on `symbol`'s book below 99% of its mark price: orders a move of the
/// price left crossed with the market makers' quotes, which sit within a fraction of a percent
/// of it.
fn crossed_asks(fork: &mut Fork, symbol: &str) -> usize {
    let mark = fork.phoenix().mark_price(symbol).unwrap().ticks;
    fork.phoenix()
        .resting_orders(symbol)
        .unwrap()
        .iter()
        .filter(|order| order.side == Side::Ask && order.ticks * 100 < mark * 99)
        .count()
}

/// A rise of `symbol`'s price that leaves its cheapest resting ask well below the market
/// makers' moved quotes: 15%, or more where the book's asks sit further up.
fn crossing_rise(fork: &mut Fork, symbol: &str) -> Scale {
    let mark = fork.phoenix().mark_price(symbol).unwrap().ticks;
    let cheapest = fork
        .phoenix()
        .resting_orders(symbol)
        .unwrap()
        .iter()
        .filter(|order| order.side == Side::Ask)
        .map(|order| order.ticks)
        .min()
        .expect("the book holds a resting ask");
    let target = (mark * 115 / 100).max(cheapest * 110 / 100);
    Scale::ratio(target, NonZeroU64::new(mark).unwrap())
}

fn phoenix_error(result: Result<impl std::fmt::Debug, ForkError>) -> Vec<String> {
    match result {
        Err(ForkError::Transaction { logs, .. }) => logs,
        other => panic!("expected Phoenix to refuse, got {other:?}"),
    }
}

fn logged(logs: &[String], text: &str) -> bool {
    logs.iter().any(|line| line.contains(text))
}

#[test]
#[ignore = "needs the mainnet snapshot: make fork-test"]
fn phoenix_lists_the_markets_that_hedge_jlp() -> Result<(), ForkError> {
    let mut fork = fork();
    let mut assets = Vec::new();
    for symbol in ["SOL", ETH, "BTC"] {
        let market = fork.phoenix().market(symbol)?;
        assert_eq!(market.symbol, symbol);
        assert!(market.tick_size > 0, "{market:?}");
        assert_ne!(market.orderbook, market.splines);
        assets.push(market.asset_id);
    }
    assets.sort_unstable();
    assets.dedup();
    assert_eq!(assets.len(), 3, "{assets:?}");
    assert!(matches!(
        fork.phoenix().market("NOPE"),
        Err(ForkError::UnknownName(_))
    ));
    Ok(())
}

#[test]
#[ignore = "needs the mainnet snapshot: make fork-test"]
fn a_registered_trader_needs_activation_to_deposit() -> Result<(), ForkError> {
    let mut fork = fork();
    let (usdc, _) = mints(&fork);
    let authority = keypair("new trader");
    fork.set_token_balance(&authority.pubkey(), &usdc, DEPOSIT)?;

    let trader = fork.phoenix().register(authority.pubkey())?;
    assert_eq!(trader.authority, authority.pubkey());
    assert_eq!(fork.phoenix().trader(trader.address)?, trader);
    // Registration leaves a trader as Phoenix leaves a frozen one: it may place orders,
    // which it has no collateral for, and nothing else.
    let registered = fork.phoenix().capabilities(&trader)?;
    assert_eq!(registered, TraderCapabilityFlags::frozen());
    assert!(!registered.is_ready());
    assert_eq!(fork.phoenix().collateral(&trader)?, 0);
    // A second registration of the same authority is refused.
    assert!(fork.phoenix().register(authority.pubkey()).is_err());

    let logs = phoenix_error(fork.phoenix().deposit_usdc(&trader, &authority, DEPOSIT));
    assert!(logged(&logs, "TraderCapabilityDenied"), "{logs:#?}");
    assert_eq!(fork.token_balance(&authority.pubkey(), &usdc)?, DEPOSIT);

    fork.phoenix().activate(&trader)?;
    assert_eq!(
        fork.phoenix().capabilities(&trader)?,
        TraderCapabilityFlags::cold()
    );
    fork.phoenix().deposit_usdc(&trader, &authority, DEPOSIT)?;
    assert_eq!(
        fork.phoenix().collateral(&trader)?,
        i64::try_from(DEPOSIT).unwrap()
    );
    assert_eq!(fork.token_balance(&authority.pubkey(), &usdc)?, 0);
    Ok(())
}

#[test]
#[ignore = "needs the mainnet snapshot: make fork-test"]
fn ember_wraps_and_unwraps_usdc_one_for_one() -> Result<(), ForkError> {
    let mut fork = fork();
    let (usdc, collateral) = mints(&fork);
    let owner = keypair("ember user");
    fork.set_token_balance(&owner.pubkey(), &usdc, DEPOSIT)?;
    let balances = |fork: &Fork| {
        (
            fork.token_balance(&owner.pubkey(), &usdc).unwrap(),
            fork.token_balance(&owner.pubkey(), &collateral).unwrap(),
        )
    };

    fork.phoenix().wrap_usdc(&owner, 400 * DOLLAR)?;
    assert_eq!(balances(&fork), (600 * DOLLAR, 400 * DOLLAR));
    fork.phoenix().unwrap_usdc(&owner, 150 * DOLLAR)?;
    assert_eq!(balances(&fork), (750 * DOLLAR, 250 * DOLLAR));
    fork.phoenix().unwrap_usdc(&owner, 250 * DOLLAR)?;
    assert_eq!(balances(&fork), (DEPOSIT, 0));
    Ok(())
}

#[test]
#[ignore = "needs the mainnet snapshot: make fork-test"]
fn a_withdrawal_within_the_budget_is_paid_at_once_and_free() -> Result<(), ForkError> {
    let mut fork = fork();
    let (usdc, collateral) = mints(&fork);
    let (authority, trader) = funded_trader(&mut fork, "withdrawing trader", DEPOSIT);
    let limits = fork.phoenix().withdrawal_limits()?;
    let amount = 100 * DOLLAR;
    assert!(amount <= limits.remaining_budget, "{limits:?}");

    let withdrawal = fork.phoenix().withdraw(&trader, &authority, amount)?;
    assert!(matches!(withdrawal, Withdrawal::Paid(_)), "{withdrawal:?}");
    assert_eq!(
        fork.token_balance(&authority.pubkey(), &collateral)?,
        amount
    );
    // No fee, whatever fee the queue records.
    assert_eq!(
        fork.phoenix().collateral(&trader)?,
        i64::try_from(DEPOSIT - amount).unwrap()
    );
    assert_eq!(fork.phoenix().queued_withdrawal(&trader)?, None);

    fork.phoenix().unwrap_usdc(&authority, amount)?;
    assert_eq!(fork.token_balance(&authority.pubkey(), &usdc)?, amount);
    Ok(())
}

#[test]
#[ignore = "needs the mainnet snapshot: make fork-test"]
fn a_withdrawal_beyond_the_budget_waits_until_the_crank_pays_it() -> Result<(), ForkError> {
    let mut fork = fork();
    let (_, collateral) = mints(&fork);
    let (authority, trader) = funded_trader(&mut fork, "queued trader", DEPOSIT);
    fork.phoenix().set_withdraw_budget(0)?;

    // The request succeeds, pays nothing and holds no collateral back.
    let first = fork.phoenix().withdraw(&trader, &authority, 100 * DOLLAR)?;
    assert!(matches!(first, Withdrawal::Queued(_)), "{first:?}");
    assert_eq!(fork.token_balance(&authority.pubkey(), &collateral)?, 0);
    assert_eq!(
        fork.phoenix().collateral(&trader)?,
        i64::try_from(DEPOSIT).unwrap()
    );
    assert_eq!(
        fork.phoenix().queued_withdrawal(&trader)?,
        Some(100 * DOLLAR)
    );

    // A second request takes the first one's place.
    let amount = 10 * DOLLAR;
    let second = fork.phoenix().withdraw(&trader, &authority, amount)?;
    assert!(matches!(second, Withdrawal::Queued(_)), "{second:?}");
    assert_eq!(fork.phoenix().queued_withdrawal(&trader)?, Some(amount));

    // Without budget the crank succeeds and pays nothing.
    fork.phoenix().consume_withdraw_queue(&trader)?;
    assert_eq!(fork.phoenix().queued_withdrawal(&trader)?, Some(amount));
    assert_eq!(fork.token_balance(&authority.pubkey(), &collateral)?, 0);

    // Once the budget has refilled enough, it pays, and the trader pays the fee.
    let limits = fork.phoenix().withdrawal_limits()?;
    let needed = amount + limits.enqueueing_fee;
    assert!(limits.replenish_per_slot > 0, "{limits:?}");
    let slots = needed.div_ceil(limits.replenish_per_slot) + 1;
    fork.warp(Duration::from_millis(slots * 400))?;
    fork.phoenix().restamp()?;
    fork.phoenix().consume_withdraw_queue(&trader)?;
    assert_eq!(fork.phoenix().queued_withdrawal(&trader)?, None);
    assert_eq!(
        fork.token_balance(&authority.pubkey(), &collateral)?,
        amount
    );
    assert_eq!(
        fork.phoenix().collateral(&trader)?,
        i64::try_from(DEPOSIT - amount - limits.enqueueing_fee).unwrap()
    );
    Ok(())
}

/// The crank pays a queued request into whichever token account of the wallet its caller
/// names: anyone can create one for any wallet, so the payout of the autopilot's request can
/// land outside the PDA's associated token account (ADR 0009, F2 of its review).
#[test]
#[ignore = "needs the mainnet snapshot: make fork-test"]
fn the_crank_pays_any_token_account_of_the_wallet() -> Result<(), ForkError> {
    let mut fork = fork();
    let (_, collateral) = mints(&fork);
    let (authority, trader) = funded_trader(&mut fork, "decoy trader", DEPOSIT);
    fork.phoenix().set_withdraw_budget(0)?;
    let amount = 10 * DOLLAR;
    let queued = fork.phoenix().withdraw(&trader, &authority, amount)?;
    assert!(matches!(queued, Withdrawal::Queued(_)), "{queued:?}");
    let limits = fork.phoenix().withdrawal_limits()?;
    let slots = (amount + limits.enqueueing_fee).div_ceil(limits.replenish_per_slot) + 1;
    fork.warp(Duration::from_millis(slots * 400))?;
    fork.phoenix().restamp()?;

    // An account of the wallet's at an address of the cranker's choosing, not the
    // associated one.
    let decoy = keypair("decoy token account").pubkey();
    fork.create_token_account_at(decoy, &authority.pubkey(), &collateral)?;
    fork.phoenix().consume_withdraw_queue_into(&trader, decoy)?;
    assert_eq!(fork.phoenix().queued_withdrawal(&trader)?, None);
    assert_eq!(fork.token_balance(&authority.pubkey(), &collateral)?, 0);
    let paid = fork.account(&decoy).expect("the decoy exists");
    let paid = u64::from_le_bytes(paid.data[64..72].try_into().unwrap());
    assert_eq!(paid, amount);
    assert_eq!(
        fork.phoenix().collateral(&trader)?,
        i64::try_from(DEPOSIT - amount - limits.enqueueing_fee).unwrap()
    );
    Ok(())
}

#[test]
#[ignore = "needs the mainnet snapshot: make fork-test"]
fn a_short_needs_more_margin_as_the_price_rises() -> Result<(), ForkError> {
    let mut fork = fork();
    let (_, trader) = short_trader(&mut fork, "short trader", 5);
    let position = fork.phoenix().position(&trader, ETH)?;
    assert!(position < 0, "a short holds {position} lots");
    let before = fork.phoenix().margin(trader.address)?;
    assert_eq!(before.position_count, 1);
    assert!(before.maintenance_margin_quote_lots > 0);
    // Opening it cost the taker fee.
    assert!(fork.phoenix().collateral(&trader)? < i64::try_from(DEPOSIT).unwrap());

    fork.phoenix().scale_mark_price(ETH, Scale::percent(110))?;
    let after = fork.phoenix().margin(trader.address)?;
    assert!(
        after.maintenance_margin_quote_lots > before.maintenance_margin_quote_lots,
        "maintenance {} → {}",
        before.maintenance_margin_quote_lots,
        after.maintenance_margin_quote_lots
    );
    assert!(after.unrealized_pnl_quote_lots < before.unrealized_pnl_quote_lots);
    assert!(after.effective_collateral_quote_lots < before.effective_collateral_quote_lots);
    assert_eq!(fork.phoenix().position(&trader, ETH)?, position);
    Ok(())
}

/// Phoenix's mark prices are cranked every slot on mainnet, and its risk checks refuse one
/// that has not moved for 50 slots (about 20 s). A test that warps the fork further must
/// restamp them, as a keeper must not act on a stale market.
#[test]
#[ignore = "needs the mainnet snapshot: make fork-test"]
fn a_margin_view_needs_fresh_mark_prices() -> Result<(), ForkError> {
    let mut fork = fork();
    let (_, trader) = short_trader(&mut fork, "short trader", 5);
    let fresh = fork.phoenix().margin(trader.address)?;

    fork.warp(Duration::from_mins(1))?;
    let logs = phoenix_error(fork.phoenix().margin(trader.address));
    assert!(logged(&logs, "OracleMarkPriceUnavailable"), "{logs:#?}");

    fork.phoenix().restamp()?;
    let restamped = fork.phoenix().margin(trader.address)?;
    assert_eq!(restamped.position_count, fresh.position_count);
    assert_eq!(
        restamped.maintenance_margin_quote_lots,
        fresh.maintenance_margin_quote_lots
    );
    Ok(())
}

#[test]
#[ignore = "needs the mainnet snapshot: make fork-test"]
fn any_wallet_may_liquidate_a_trader_below_maintenance_margin() -> Result<(), ForkError> {
    let mut fork = fork();
    let (_, victim) = short_trader(&mut fork, "liquidated trader", 10);
    let position = fork.phoenix().position(&victim, ETH)?;
    let size = position.unsigned_abs();
    // A wallet with no Phoenix account and no tokens.
    let liquidator = keypair("liquidator wallet");
    let limit = |fork: &mut Fork| fork.phoenix().mark_price(ETH).unwrap().ticks * 12 / 10;

    let healthy_limit = limit(&mut fork);
    let logs = phoenix_error(fork.phoenix().liquidate_via_market_order(
        &liquidator,
        &victim,
        ETH,
        size,
        healthy_limit,
    ));
    assert!(
        logged(&logs, "LiquidationPositionNotLiquidatable"),
        "{logs:#?}"
    );
    assert_eq!(fork.phoenix().position(&victim, ETH)?, position);

    let shock = rise_to(&fork, &victim, ETH, RiskTier::Liquidatable);
    fork.phoenix().scale_mark_price(ETH, shock)?;
    let shocked = fork.phoenix().margin(victim.address)?;
    assert_eq!(shocked.is_liquidatable, 1, "{shocked:?}");

    let shocked_limit = limit(&mut fork);
    fork.phoenix()
        .liquidate_via_market_order(&liquidator, &victim, ETH, size, shocked_limit)?;
    let left = fork.phoenix().position(&victim, ETH)?;
    assert!(
        (position..=0).contains(&left) && left != position,
        "{position} → {left}"
    );
    let after = fork.phoenix().margin(victim.address)?;
    assert!(
        after.risk_tier < shocked.risk_tier || after.position_count == 0,
        "{after:?}"
    );
    Ok(())
}

/// Phoenix liquidates on the same fresh prices its margin view needs: a mark price at most
/// 50 slots old. Past that, no one can liquidate the trader, and Ballast's autopilot, which
/// reads the trader's margin through that view, cannot act either: the two windows close
/// together (threat model C8).
///
/// The age is the oracles', not the mark price's: the oracles lag the mark by a few slots,
/// and aged from the mark, the view refused at 49 on the snapshot of 2026-12-06 14:44 UTC
/// and answered at 50 on the one of 2026-12-05. Aged from the oldest oracle price of every
/// market, it answers at 50 on both.
#[test]
#[ignore = "needs the mainnet snapshot: make fork-test"]
fn a_liquidation_needs_a_mark_price_at_most_50_slots_old() -> Result<(), ForkError> {
    let mut fork = fork();
    let (_, victim) = short_trader(&mut fork, "stale liquidated trader", 10);
    let position = fork.phoenix().position(&victim, ETH)?;
    let size = position.unsigned_abs();
    let liquidator = keypair("liquidator wallet");
    let shock = rise_to(&fork, &victim, ETH, RiskTier::Liquidatable);
    fork.phoenix().scale_mark_price(ETH, shock)?;
    // Every market's prices at the clock's slot, not only ETH's, so that the ages below are
    // set here and not by how old the snapshot left each market.
    fork.phoenix().restamp()?;
    let limit = fork.phoenix().mark_price(ETH)?.ticks * 12 / 10;
    // Phoenix ages a mark price from its oracles' prices, which lag the mark by a few slots.
    // The stale side ages every price, the mark prices included, past the window; the fresh
    // side ages the oldest oracle price of any market to the window's edge.
    let now = fork.clock().slot;
    let oldest_oracle = fork
        .phoenix()
        .mark_prices()?
        .iter()
        .filter_map(|mark| mark.oracle_slot)
        .min()
        .expect("no market has an oracle price");
    let aged = |since: u64, slots: u64| {
        let by = (since + slots)
            .checked_sub(now)
            .expect("the prices are already older than that");
        let mut aged = fork.clone();
        aged.warp(Duration::from_millis(by * 400)).unwrap();
        aged
    };

    let mut stale = aged(now, STALE_AFTER_SLOTS + 1);
    let logs = phoenix_error(stale.phoenix().margin(victim.address));
    assert!(logged(&logs, "OracleMarkPriceUnavailable"), "{logs:#?}");
    let logs = phoenix_error(stale.phoenix().liquidate_via_market_order(
        &liquidator,
        &victim,
        ETH,
        size,
        limit,
    ));
    assert!(logged(&logs, "OracleMarkPriceUnavailable"), "{logs:#?}");
    assert!(logged(&logs, "for Liquidation"), "{logs:#?}");
    assert_eq!(stale.phoenix().position(&victim, ETH)?, position);

    let mut fresh = aged(oldest_oracle, STALE_AFTER_SLOTS);
    assert_eq!(fresh.phoenix().margin(victim.address)?.is_liquidatable, 1);
    fresh
        .phoenix()
        .liquidate_via_market_order(&liquidator, &victim, ETH, size, limit)?;
    let left = fresh.phoenix().position(&victim, ETH)?;
    assert!(
        (position..=0).contains(&left) && left != position,
        "{position} → {left}"
    );
    Ok(())
}

/// Phoenix's authority can halt the whole exchange: by maintenance, or by leaving a restart
/// of the cluster unacknowledged. While it is halted Phoenix refuses deposits, withdrawals
/// and orders, reducing ones too, and still answers its views; once the authority resumes
/// it, the trader trades as before.
#[test]
#[ignore = "needs the mainnet snapshot: make fork-test"]
fn a_halted_exchange_refuses_deposits_withdrawals_and_orders() -> Result<(), ForkError> {
    type Switch = fn(&mut Fork) -> Result<(), ForkError>;
    let halts: [(&str, Switch, Switch); 2] = [
        (
            "maintenance",
            |fork| fork.phoenix().set_maintenance(true),
            |fork| fork.phoenix().set_maintenance(false),
        ),
        ("a restart", Fork::restart_cluster, |fork| {
            fork.phoenix().acknowledge_restart()
        }),
    ];
    let mut fork = fork();
    assert!(fork.phoenix().exchange_active()?);
    let (usdc, _) = mints(&fork);
    let (authority, trader) = short_trader(&mut fork, "halted trader", 5);
    let position = fork.phoenix().position(&trader, ETH)?;
    let collateral = fork.phoenix().collateral(&trader)?;
    fork.set_token_balance(&authority.pubkey(), &usdc, DOLLAR)?;

    for (name, halt, resume) in halts {
        let mut halted = fork.clone();
        halt(&mut halted)?;
        assert!(!halted.phoenix().exchange_active()?, "{name}");
        let mut phoenix = halted.phoenix();
        for refused in [
            phoenix.deposit_usdc(&trader, &authority, DOLLAR).map(drop),
            phoenix.withdraw(&trader, &authority, DOLLAR).map(drop),
            phoenix
                .market_order(&trader, &authority, ETH, Side::Ask, 1)
                .map(drop),
            phoenix
                .market_order(&trader, &authority, ETH, Side::Bid, 1)
                .map(drop),
        ] {
            let logs = phoenix_error(refused);
            assert!(logged(&logs, EXCHANGE_HALTED), "{name}: {logs:#?}");
        }
        assert_eq!(phoenix.position(&trader, ETH)?, position, "{name}");
        assert_eq!(phoenix.collateral(&trader)?, collateral, "{name}");
        assert_eq!(
            phoenix.margin(trader.address)?.position_count,
            1,
            "{name}: the views still answer"
        );

        resume(&mut halted)?;
        let mut phoenix = halted.phoenix();
        assert!(phoenix.exchange_active()?, "{name}");
        phoenix.market_order(&trader, &authority, ETH, Side::Bid, 1)?;
        assert_eq!(phoenix.position(&trader, ETH)?, position + 1, "{name}");
    }
    Ok(())
}

#[test]
#[ignore = "needs the mainnet snapshot: make fork-test"]
fn a_trader_may_take_over_a_position_below_backstop_margin() -> Result<(), ForkError> {
    let mut fork = fork();
    let (_, victim) = short_trader(&mut fork, "liquidated trader", 10);
    let position = fork.phoenix().position(&victim, ETH)?;
    let size = position.unsigned_abs();
    let (liquidator, account) = funded_trader(&mut fork, "backstop liquidator", 10 * DEPOSIT);

    // Below maintenance margin but above backstop margin, a takeover is refused...
    let mut liquidatable = fork.clone();
    let shock = rise_to(&fork, &victim, ETH, RiskTier::Liquidatable);
    liquidatable.phoenix().scale_mark_price(ETH, shock)?;
    assert_eq!(
        risk_tier(&mut liquidatable, &victim),
        RiskTier::Liquidatable as u8
    );
    let logs = phoenix_error(liquidatable.phoenix().liquidation_transfer(
        &liquidator,
        &account,
        &victim,
        ETH,
        size,
    ));
    assert!(
        logged(&logs, "LiquidationPositionNotLiquidatable"),
        "{logs:#?}"
    );

    // ...and below backstop margin, it moves the position at the mark price.
    let shock = rise_to(&fork, &victim, ETH, RiskTier::BackstopLiquidatable);
    fork.phoenix().scale_mark_price(ETH, shock)?;
    fork.phoenix()
        .liquidation_transfer(&liquidator, &account, &victim, ETH, size)?;
    let left = fork.phoenix().position(&victim, ETH)?;
    let taken = fork.phoenix().position(&account, ETH)?;
    assert!(taken < 0, "the liquidator took {taken} lots");
    assert_eq!(left + taken, position);
    Ok(())
}

/// Phoenix's risk authority can freeze an account at any time (B2): it may then only
/// reduce its positions, and neither deposit nor withdraw.
#[test]
#[ignore = "needs the mainnet snapshot: make fork-test"]
fn a_frozen_trader_can_only_reduce_its_position() -> Result<(), ForkError> {
    let mut fork = fork();
    let (usdc, _) = mints(&fork);
    let (authority, trader) = short_trader(&mut fork, "frozen trader", 5);
    let position = fork.phoenix().position(&trader, ETH)?;
    fork.phoenix()
        .set_capabilities(&trader, TraderCapabilityFlags::frozen())?;

    fork.set_token_balance(&authority.pubkey(), &usdc, DOLLAR)?;
    let logs = phoenix_error(fork.phoenix().deposit_usdc(&trader, &authority, DOLLAR));
    assert!(logged(&logs, "TraderCapabilityDenied"), "{logs:#?}");
    let logs = phoenix_error(fork.phoenix().withdraw(&trader, &authority, DOLLAR));
    assert!(logged(&logs, "TraderCapabilityDenied"), "{logs:#?}");
    let logs = phoenix_error(
        fork.phoenix()
            .market_order(&trader, &authority, ETH, Side::Ask, 1),
    );
    assert!(logged(&logs, "OrderReduceOnlyViolation"), "{logs:#?}");
    assert_eq!(fork.phoenix().position(&trader, ETH)?, position);

    let half = position.unsigned_abs() / 2;
    fork.phoenix()
        .market_order(&trader, &authority, ETH, Side::Bid, half)?;
    assert_eq!(
        fork.phoenix().position(&trader, ETH)?,
        position + i64::try_from(half).unwrap()
    );
    Ok(())
}

/// A reduce-only trader, the other state Phoenix's risk authority can impose, may still
/// reduce its positions and move its collateral.
#[test]
#[ignore = "needs the mainnet snapshot: make fork-test"]
fn a_reduce_only_trader_may_move_collateral_but_not_add_risk() -> Result<(), ForkError> {
    let mut fork = fork();
    let (usdc, _) = mints(&fork);
    let (authority, trader) = short_trader(&mut fork, "reduce-only trader", 5);
    let position = fork.phoenix().position(&trader, ETH)?;
    fork.phoenix()
        .set_capabilities(&trader, TraderCapabilityFlags::reduce_only())?;

    let logs = phoenix_error(
        fork.phoenix()
            .market_order(&trader, &authority, ETH, Side::Ask, 1),
    );
    assert!(logged(&logs, "OrderReduceOnlyViolation"), "{logs:#?}");
    assert_eq!(fork.phoenix().position(&trader, ETH)?, position);

    let half = position.unsigned_abs() / 2;
    fork.phoenix()
        .market_order(&trader, &authority, ETH, Side::Bid, half)?;
    assert_eq!(
        fork.phoenix().position(&trader, ETH)?,
        position + i64::try_from(half).unwrap()
    );

    let collateral = fork.phoenix().collateral(&trader)?;
    fork.set_token_balance(&authority.pubkey(), &usdc, DOLLAR)?;
    fork.phoenix().deposit_usdc(&trader, &authority, DOLLAR)?;
    let withdrawal = fork.phoenix().withdraw(&trader, &authority, DOLLAR)?;
    assert!(matches!(withdrawal, Withdrawal::Paid(_)), "{withdrawal:?}");
    assert_eq!(fork.phoenix().collateral(&trader)?, collateral);
    Ok(())
}

/// A fast rise moves the market makers' quotes past asks resting at the old prices. Phoenix
/// uncrosses such a book at the start of the next taker's order, all of it, and the order
/// pays for it; Phoenix's uncross crank, which any wallet may send, does the work in
/// transactions of its own, after which an order costs what it does on a quiet book. Ballast's
/// reduction is such an order (T-76).
#[test]
#[ignore = "needs the mainnet snapshot: make fork-test"]
fn a_taker_pays_to_uncross_a_crossed_book_unless_the_crank_did() -> Result<(), ForkError> {
    let mut costs = Vec::new();
    for crank in [false, true] {
        let mut fork = fork();
        let (authority, trader) = funded_trader(&mut fork, "crossed-book trader", DEPOSIT);
        let lots = lots_for(&mut fork, &trader, SOL, 1);
        fork.phoenix()
            .market_order(&trader, &authority, SOL, Side::Ask, lots)?;
        let rise = crossing_rise(&mut fork, SOL);
        fork.phoenix().scale_mark_price(SOL, rise)?;
        let crossed = crossed_asks(&mut fork, SOL);
        assert!(crossed > 0, "the rise left no ask crossed");

        if crank {
            let cranks = fork.phoenix().uncross(SOL)?;
            // Cranks until one finds nothing more to match.
            assert!(cranks.len() >= 2, "{} cranks", cranks.len());
            assert_eq!(crossed_asks(&mut fork, SOL), 0);
            let units: Vec<u64> = cranks.iter().map(|receipt| receipt.compute_units).collect();
            println!("{crossed} crossed asks uncrossed by cranks of {units:?} compute units");
        }
        let order = fork
            .phoenix()
            .market_order(&trader, &authority, SOL, Side::Bid, lots / 2)?;
        assert_eq!(
            crossed_asks(&mut fork, SOL),
            0,
            "the order uncrossed the book"
        );
        costs.push(order.compute_units);
    }
    let [on_crossed, after_crank] = costs[..] else {
        panic!("{costs:?}");
    };
    println!(
        "an order on the crossed book: {on_crossed} compute units; after the crank: {after_crank}"
    );
    assert!(
        on_crossed > after_crank,
        "{on_crossed} against {after_crank}"
    );
    Ok(())
}

/// A request queued before Phoenix's exchange halted does not survive the halt: the crank runs,
/// and drops the request (`ExchangeInactive`) instead of paying it, taking no fee, as it does
/// for a frozen trader. The collateral stays on Phoenix, whole.
#[test]
#[ignore = "needs the mainnet snapshot: make fork-test"]
fn a_halted_exchange_drops_the_withdraw_queue() -> Result<(), ForkError> {
    let mut fork = fork();
    let (authority, trader) = funded_trader(&mut fork, "halted queue trader", DEPOSIT);
    let max_budget = fork.phoenix().withdrawal_limits()?.max_budget;
    fork.phoenix().set_withdraw_budget(0)?;
    let withdrawal = fork.phoenix().withdraw(&trader, &authority, DEPOSIT / 4)?;
    assert!(
        matches!(withdrawal, Withdrawal::Queued(_)),
        "{withdrawal:?}"
    );
    fork.phoenix().set_withdraw_budget(max_budget)?;
    let (_, collateral_mint) = mints(&fork);

    for maintenance in [true, false] {
        let mut halted = fork.clone();
        if maintenance {
            halted.phoenix().set_maintenance(true)?;
        } else {
            halted.restart_cluster()?;
        }
        let receipt = halted.phoenix().consume_withdraw_queue(&trader)?;
        assert!(
            logged(
                &receipt.logs,
                "Dropped withdrawal request: ExchangeInactive"
            ),
            "{:#?}",
            receipt.logs
        );
        assert_eq!(halted.phoenix().queued_withdrawal(&trader)?, None);
        assert_eq!(
            halted.token_balance(&authority.pubkey(), &collateral_mint)?,
            0
        );
        assert_eq!(
            halted.phoenix().collateral(&trader)?,
            i64::try_from(DEPOSIT).unwrap()
        );
    }
    Ok(())
}
