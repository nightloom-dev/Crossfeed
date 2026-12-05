//! The owner's operations on Phoenix through the program: margin in and out, orders, and the
//! queued withdrawal the crank pays and the owner claims. The program reads the trader's
//! health from Hawkeye's views, by return data, and checks the trading envelope on it.

use std::time::Duration;

use ballast_fork::{Fork, ForkError};
use ballast_program::error::BallastError;
use ballast_program::instruction::Tag;
use ballast_program::instructions::trading::OrderArgs;
use ballast_program::venues::phoenix::address::{PHOENIX_USDC_MINT, USDC_MINT};
use phoenix_rise_accounts::global_config::GlobalConfig;

use crate::account::Ballast;
use crate::client::{Places, TOKEN, amount, code, refused, units};

/// The margin the trading tests deposit: $1,000.
const MARGIN: u64 = 1_000 * TOKEN;
/// Phoenix's error for a withdrawal too soon after a deposit (`WithdrawDepositCooldownActive`).
const DEPOSIT_COOLDOWN: u32 = 37_123;
/// Where `deposit_cooldown_period_in_slots` sits in Phoenix's `GlobalConfig`, as
/// `phoenix-rise-accounts` 0.15 lays it out; [`set_deposit_cooldown`] reads it back with the SDK.
const COOLDOWN_AT: usize = 512;
/// An order's side: buy.
const BUY: u8 = 0;
/// An order's side: sell.
const SELL: u8 = 1;

/// The arguments of an order of `base_lots` on `side`, filled no worse than `price_limit`.
fn order(side: u8, base_lots: u64, price_limit: u64) -> Vec<u8> {
    let args = OrderArgs {
        side,
        base_lots: base_lots.into(),
        price_limit: price_limit.into(),
    };
    bytemuck::bytes_of(&args).to_vec()
}

/// An account opened on both venues with [`MARGIN`] deposited on Phoenix.
fn with_margin(name: &str) -> Ballast {
    let mut ballast = Ballast::opened(name);
    ballast.fund(&USDC_MINT, MARGIN);
    ballast
        .send(Tag::DepositMargin, &Places::new(), &amount(MARGIN))
        .unwrap();
    ballast
}

/// The places of `symbol`'s market, for an order on it, and its mark price in ticks.
fn market(ballast: &mut Ballast, symbol: &str) -> (Places, u64, u64) {
    let market = ballast.fork.phoenix().market(symbol).unwrap();
    let mark = ballast.fork.phoenix().mark_price(symbol).unwrap().ticks;
    let places = Places::new()
        .with("orderbook", market.orderbook)
        .with("splines", market.splines);
    (places, mark, market.tick_size)
}

/// Phoenix's deposit cooldown, in slots.
fn deposit_cooldown(fork: &Fork) -> u64 {
    let address = fork.address("phoenix.global_config").unwrap();
    let account = fork.account(&address).unwrap();
    GlobalConfig::try_from_account_bytes(&account.data)
        .unwrap()
        .deposit_cooldown_period_in_slots()
}

/// Sets Phoenix's deposit cooldown, in slots, as its authority may.
fn set_deposit_cooldown(fork: &mut Fork, slots: u64) {
    let address = fork.address("phoenix.global_config").unwrap();
    let mut account = fork.account(&address).unwrap();
    account.data[COOLDOWN_AT..COOLDOWN_AT + 8].copy_from_slice(&slots.to_le_bytes());
    fork.set_account(address, account).unwrap();
    assert_eq!(
        deposit_cooldown(fork),
        slots,
        "the cooldown is not where Phoenix reads it"
    );
}

/// Moves the fork past Phoenix's deposit cooldown, if it has one, with the venues' prices
/// restamped.
fn wait_out_cooldown(fork: &mut Fork) {
    let slots = deposit_cooldown(fork);
    if slots > 0 {
        fork.warp(Duration::from_millis((slots + 1) * 400)).unwrap();
        fork.phoenix().restamp().unwrap();
        fork.kamino().restamp().unwrap();
    }
}

#[test]
#[ignore = "needs the mainnet snapshot and the SBF build: make fork-test"]
pub(crate) fn margin_and_orders_move_through_phoenix() {
    let mut ballast = Ballast::opened("trading: orders");
    let trader = ballast.trader();
    ballast.fund(&USDC_MINT, MARGIN);

    // Ember wraps the USDC into Phoenix's collateral token, which Phoenix takes.
    let receipt = ballast
        .send(Tag::DepositMargin, &Places::new(), &amount(MARGIN))
        .unwrap();
    println!("deposit_margin: {} CU", units(&receipt));
    assert_eq!(ballast.balance(&USDC_MINT), 0);
    assert_eq!(ballast.balance(&PHOENIX_USDC_MINT), 0);
    let collateral = ballast.fork.phoenix().collateral(&trader).unwrap();
    assert_eq!(collateral, i64::try_from(MARGIN).unwrap());

    // A short of half the margin's worth of SOL: far inside the trading band.
    let (sol, mark, tick_size) = market(&mut ballast, "SOL");
    let base_lots = MARGIN / 2 / (mark * tick_size);
    assert!(base_lots > 0);
    let receipt = ballast
        .send(
            Tag::PlaceOrder,
            &sol,
            &order(SELL, base_lots, mark * 9 / 10),
        )
        .unwrap();
    println!("place_order: {} CU", units(&receipt));
    let short = ballast.fork.phoenix().position(&trader, "SOL").unwrap();
    assert!(
        short < 0 && short.unsigned_abs() <= base_lots,
        "{short} of {base_lots}"
    );

    // Twenty times the margin's worth: Phoenix's initial margin covers it, the trading band
    // does not. Hawkeye reports the trader's health after the fill; the program reads it and
    // refuses, and the fill goes with the transaction.
    let (error, logs) = refused(ballast.send(
        Tag::PlaceOrder,
        &sol,
        &order(SELL, base_lots * 40, mark * 9 / 10),
    ));
    assert_eq!(error, code(BallastError::BelowTradingMinimum), "{logs:#?}");
    assert_eq!(
        ballast.fork.phoenix().position(&trader, "SOL").unwrap(),
        short
    );

    // Buying back half the short, at most 10% above the mark price.
    let half = short.unsigned_abs() / 2;
    let receipt = ballast
        .send(Tag::ReducePosition, &sol, &order(BUY, half, mark * 11 / 10))
        .unwrap();
    println!("reduce_position: {} CU", units(&receipt));
    let rest = ballast.fork.phoenix().position(&trader, "SOL").unwrap();
    assert_eq!(rest, short + i64::try_from(half).unwrap());

    // A reduction on the side that would add to the short: Phoenix refuses it.
    let (error, logs) =
        refused(ballast.send(Tag::ReducePosition, &sol, &order(SELL, half, mark * 9 / 10)));
    assert!(
        logs.iter()
            .any(|log| log.contains("OrderReduceOnlyIncreaseExposure")),
        "{error:#x}: {logs:#?}"
    );

    let receipt = ballast.send(Tag::CancelOrders, &sol, &[]).unwrap();
    println!("cancel_orders: {} CU", units(&receipt));

    // A tenth of the margin back, paid at once: Ember unwraps it into the account's USDC.
    wait_out_cooldown(&mut ballast.fork);
    let withdrawn = MARGIN / 10;
    let receipt = ballast
        .send(Tag::WithdrawMargin, &Places::new(), &amount(withdrawn))
        .unwrap();
    println!("withdraw_margin, paid: {} CU", units(&receipt));
    assert_eq!(
        ballast.fork.phoenix().queued_withdrawal(&trader).unwrap(),
        None
    );
    assert_eq!(ballast.balance(&USDC_MINT), withdrawn);
    assert_eq!(ballast.balance(&PHOENIX_USDC_MINT), 0);
}

#[test]
#[ignore = "needs the mainnet snapshot and the SBF build: make fork-test"]
pub(crate) fn a_queued_withdrawal_is_paid_by_the_crank_and_claimed() {
    let mut ballast = with_margin("trading: queue");
    let trader = ballast.trader();
    wait_out_cooldown(&mut ballast.fork);

    // With Phoenix's budget spent, the request waits in its queue and nothing is paid.
    let max_budget = ballast
        .fork
        .phoenix()
        .withdrawal_limits()
        .unwrap()
        .max_budget;
    ballast.fork.phoenix().set_withdraw_budget(0).unwrap();
    let withdrawn = MARGIN / 4;
    let receipt = ballast
        .send(Tag::WithdrawMargin, &Places::new(), &amount(withdrawn))
        .unwrap();
    println!("withdraw_margin, queued: {} CU", units(&receipt));
    assert_eq!(
        ballast.fork.phoenix().queued_withdrawal(&trader).unwrap(),
        Some(withdrawn)
    );
    assert_eq!(ballast.balance(&USDC_MINT), 0);

    // Nothing paid yet: nothing to claim.
    let (error, logs) = refused(ballast.send(Tag::ClaimMargin, &Places::new(), &[]));
    assert_eq!(error, code(BallastError::ZeroAmount), "{logs:#?}");

    // Anyone's crank pays the request in Phoenix's collateral token into the account's
    // token account of it; the owner's claim unwraps all of it into USDC.
    ballast
        .fork
        .phoenix()
        .set_withdraw_budget(max_budget)
        .unwrap();
    ballast
        .fork
        .phoenix()
        .consume_withdraw_queue(&trader)
        .unwrap();
    assert_eq!(
        ballast.fork.phoenix().queued_withdrawal(&trader).unwrap(),
        None
    );
    let paid = ballast.balance(&PHOENIX_USDC_MINT);
    assert!(paid > 0 && paid <= withdrawn, "{paid} of {withdrawn}");
    let receipt = ballast.send(Tag::ClaimMargin, &Places::new(), &[]).unwrap();
    println!("claim_margin: {} CU", units(&receipt));
    assert_eq!(ballast.balance(&USDC_MINT), paid);
    assert_eq!(ballast.balance(&PHOENIX_USDC_MINT), 0);
}

/// ADR 0013 asked the fork whether Phoenix refuses a withdrawal soon after a deposit. On
/// mainnet its deposit cooldown was zero slots (snapshot of 2026-12-03). If Phoenix sets one,
/// the program passes its error on, and the withdrawal succeeds once the cooldown is over.
#[test]
#[ignore = "needs the mainnet snapshot and the SBF build: make fork-test"]
pub(crate) fn a_withdrawal_inside_phoenixs_deposit_cooldown_succeeds_after_it() {
    let mut ballast = Ballast::opened("trading: cooldown");
    println!(
        "Phoenix's deposit cooldown on the snapshot: {} slots",
        deposit_cooldown(&ballast.fork)
    );
    // A minute, in slots of 400 ms.
    set_deposit_cooldown(&mut ballast.fork, 150);
    ballast.fund(&USDC_MINT, MARGIN);
    ballast
        .send(Tag::DepositMargin, &Places::new(), &amount(MARGIN))
        .unwrap();

    let withdrawn = MARGIN / 10;
    let (error, logs) =
        refused(ballast.send(Tag::WithdrawMargin, &Places::new(), &amount(withdrawn)));
    assert_eq!(error, DEPOSIT_COOLDOWN, "{logs:#?}");
    assert_eq!(ballast.balance(&USDC_MINT), 0);

    wait_out_cooldown(&mut ballast.fork);
    let sent = ballast.send(Tag::WithdrawMargin, &Places::new(), &amount(withdrawn));
    assert!(
        !matches!(&sent, Err(ForkError::Transaction { .. })),
        "{sent:#?}"
    );
    assert_eq!(ballast.balance(&USDC_MINT), withdrawn);
}
