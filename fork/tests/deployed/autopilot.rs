//! The autopilot's remedies through the program's SBF build (ADR 0009). A keeper, anyone,
//! calls them. The program reads both venues' health from their mainnet programs, runs the
//! rule on it, and acts only as the rule says, then reads the venues again. Prices move as
//! markets do: the fork moves Kamino's oracle prices, and Phoenix's mark prices with every
//! price they derive from, the oracles' among them.
//!
//! The settings are the backtested ones ([`settings`]): the trading band 600 / 900 / 1500% of
//! maintenance margin, the lending band 60% / 75% of the liquidation debt, the borrow cap at
//! half the collateral, the return threshold $50. On the snapshot, Kamino lends up to 84% of
//! JLP's worth and liquidates at 85%; Phoenix's maintenance margin is about 2% of a position.

use ballast_fork::{
    Address, ForkError, KaminoReserve, Keypair, Receipt, Scale, Signer as _, keypair,
    transaction_size,
};
use ballast_math::{Action, Bps, LendingHealth, Portfolio, TradingHealth, Usd, decide};
use ballast_program::error::BallastError;
use ballast_program::events::{
    DecisionHealth, LendingHealthData, OrderSent, Protected, TradingHealthData, WithdrawalFinished,
};
use ballast_program::instruction::Tag;
use ballast_program::instructions::trading::OrderArgs;
use ballast_program::state::SettingsData;
use ballast_program::state::pod::PodI64;
use ballast_program::venues::kamino::KaminoError;
use ballast_program::venues::phoenix::address::{PHOENIX_USDC_MINT, USDC_MINT};
use ballast_program::venues::phoenix::reduce::price_limit;
use ballast_program::venues::trading::OrderSide;
use solana_compute_budget_interface::ComputeBudgetInstruction;
use solana_instruction::error::InstructionError;
use solana_transaction_error::TransactionError;

use crate::account::{Ballast, SYMBOLS, address, compute_limit, compute_price, settings};
use crate::client::{Places, TOKEN, amount, code, decode, events, refused, units};

/// The JLP an account deposits on Kamino: 10,000 JLP, $36,000 at the price `deployed` sets.
pub(crate) const COLLATERAL: u64 = 10_000 * TOKEN;
/// An order's side: sell.
const SELL: u8 = 1;
/// A ratio's unit: basis points.
const BPS: i64 = 10_000;

/// The keeper that calls the remedies.
pub(crate) fn keeper() -> Keypair {
    keypair("autopilot: keeper")
}

/// How an owner sets up an account: [`COLLATERAL`] on Kamino, `debt` of USDC borrowed against
/// it, `margin` of that on Phoenix and the rest sent to the owner's wallet, and a short of
/// each market's `notional`, in base units of USDC.
pub(crate) struct Plan {
    pub(crate) debt: u64,
    pub(crate) margin: u64,
    pub(crate) shorts: &'static [(&'static str, u64)],
}

/// `name`'s account, set up as `plan` says through the owner's instructions.
pub(crate) fn set_up(name: &str, plan: &Plan) -> Ballast {
    let mut ballast = Ballast::opened(name);
    follow(&mut ballast, plan);
    ballast
}

/// Sets up an opened account as `plan` says, through the owner's instructions.
pub(crate) fn follow(ballast: &mut Ballast, plan: &Plan) {
    let jlp = ballast
        .places
        .get("collateral_liquidity_mint")
        .unwrap()
        .to_bytes();
    ballast.fund(&jlp, COLLATERAL);
    ballast
        .send(Tag::DepositCollateral, &Places::new(), &amount(COLLATERAL))
        .unwrap();
    ballast
        .send(Tag::Borrow, &Places::new(), &amount(plan.debt))
        .unwrap();
    ballast
        .send(Tag::DepositMargin, &Places::new(), &amount(plan.margin))
        .unwrap();
    let rest = plan.debt - plan.margin;
    if rest > 0 {
        let owner = ballast.owner.pubkey();
        let wallet = ballast
            .fork
            .set_token_balance(&owner, &address(&USDC_MINT), 0)
            .unwrap();
        let to_owner = Places::new()
            .with("source", ballast.places.get("usdc_account").unwrap())
            .with("destination", wallet);
        ballast
            .send(Tag::WithdrawTokens, &to_owner, &amount(rest))
            .unwrap();
    }
    for &(symbol, notional) in plan.shorts {
        short(ballast, symbol, notional);
    }
}

/// Sells `notional` of `symbol`'s market at its mark price, filled no worse than 10% under it.
pub(crate) fn short(ballast: &mut Ballast, symbol: &str, notional: u64) {
    let market = ballast.fork.phoenix().market(symbol).unwrap();
    let mark = ballast.fork.phoenix().mark_price(symbol).unwrap().ticks;
    let args = OrderArgs {
        side: SELL,
        base_lots: (notional / (mark * market.tick_size)).into(),
        price_limit: (mark * 9 / 10).into(),
    };
    let places = Places::new()
        .with("orderbook", market.orderbook)
        .with("splines", market.splines);
    ballast
        .send(Tag::PlaceOrder, &places, bytemuck::bytes_of(&args))
        .unwrap();
}

/// The account's position on each of its pinned markets, in base lots.
pub(crate) fn positions(ballast: &mut Ballast) -> Vec<i64> {
    let trader = ballast.trader();
    SYMBOLS
        .iter()
        .map(|symbol| ballast.fork.phoenix().position(&trader, symbol).unwrap())
        .collect()
}

/// The USDC the account owes Kamino, interest included: none once klend closed the
/// obligation.
pub(crate) fn debt(ballast: &mut Ballast) -> u64 {
    let address = ballast.places.get("obligation").unwrap();
    if ballast.fork.account(&address).is_none() {
        return 0;
    }
    let obligation = ballast.fork.kamino().obligation(address).unwrap();
    ballast.fork.kamino().health(&obligation).unwrap().usdc_debt
}

/// The margin the account holds on Phoenix, in base units of USDC.
pub(crate) fn margin(ballast: &mut Ballast) -> i64 {
    let trader = ballast.trader();
    ballast.fork.phoenix().collateral(&trader).unwrap()
}

/// Equity over maintenance margin, in basis points: what the trading band bounds.
fn margin_ratio(trading: &TradingHealthData) -> i64 {
    trading.equity.get() * BPS / trading.maintenance.get()
}

/// Debt over the debt at which Kamino liquidates, in basis points: what the lending band
/// bounds.
fn utilization(lending: &LendingHealthData) -> i64 {
    lending.debt.get() * BPS / lending.liquidation_debt.get()
}

/// What the rule decides on the health a remedy read, with `settings` in force. The event
/// claims it is the remedy's own action.
pub(crate) fn decided(health: &DecisionHealth, settings: &SettingsData) -> Action {
    let usd = |value: PodI64| Usd::from_micros(value.get());
    let (lending, trading) = (&health.lending, &health.trading);
    let portfolio = Portfolio {
        lending: LendingHealth::new(
            usd(lending.collateral),
            usd(lending.debt),
            usd(lending.allowed_debt),
            usd(lending.liquidation_debt),
        )
        .unwrap(),
        trading: TradingHealth::new(
            usd(trading.equity),
            usd(trading.maintenance),
            usd(trading.initial),
            usd(trading.notional),
            usd(trading.withdrawable),
        )
        .unwrap(),
    };
    decide(&portfolio, &settings.settings().unwrap()).unwrap()
}

/// The events a remedy emitted: the orders it sent, if any, then the [`Protected`] it ends
/// with, the account's latest event. Checks that the keeper called it.
pub(crate) fn protection(ballast: &Ballast, receipt: &Receipt) -> (Vec<OrderSent>, Protected) {
    let emitted = events(receipt);
    let (last, orders) = emitted.split_last().expect("a remedy emits an event");
    let count = ballast.state().event_count.get();
    let first = count + 1 - u64::try_from(emitted.len()).unwrap();
    let orders = orders
        .iter()
        .zip(first..)
        .map(|(event, seq)| decode(event, ballast.account, seq))
        .collect();
    let protected: Protected = decode(last, ballast.account, count);
    assert_eq!(protected.caller, keeper().pubkey().to_bytes());
    (orders, protected)
}

/// The amount of a remedy's action, in base units of USDC.
fn base_units(amount: Usd) -> u64 {
    u64::try_from(amount.micros()).unwrap()
}

/// An account far from the borrow cap, its hedge a short of SOL: Kamino can lend what a
/// rally on Phoenix needs, so the rule tops up.
pub(crate) const FAR_FROM_THE_CAP: Plan = Plan {
    debt: 2_000 * TOKEN,
    margin: 2_000 * TOKEN,
    shorts: &[("SOL", 10_000 * TOKEN)],
};

/// The rally on SOL that takes [`FAR_FROM_THE_CAP`] below the trading band's minimum.
pub(crate) const SOL_RALLY: Scale = Scale::percent(110);

/// Threat: T-17, T-18, T-22, T-24, T-31, T-73.
#[test]
#[ignore = "needs the mainnet snapshot and the SBF build: make fork-test"]
pub(crate) fn a_rally_tops_up_the_hedge_with_a_borrow() {
    let mut ballast = set_up("autopilot: top up", &FAR_FROM_THE_CAP);
    let keeper = keeper();

    // Inside both bands: nothing to do, and every remedy says so.
    for tag in [
        Tag::TopUpTrading,
        Tag::RepayLending,
        Tag::ReturnExcess,
        Tag::ReduceTrading,
    ] {
        let (error, logs) = refused(ballast.send_as(&keeper, tag, &Places::new()));
        assert_eq!(
            error,
            code(BallastError::NotTriggered),
            "{}: {logs:#?}",
            tag.name()
        );
    }

    // SOL up 10%: the short loses, and Phoenix falls below the band's minimum. Kamino can lend
    // the margin back to the target, so the rule tops up; the reduction is another remedy's.
    ballast
        .fork
        .phoenix()
        .scale_mark_price("SOL", SOL_RALLY)
        .unwrap();
    let (error, logs) = refused(ballast.send_as(&keeper, Tag::ReduceTrading, &Places::new()));
    assert_eq!(error, code(BallastError::OtherRemedy), "{logs:#?}");

    let (debt_before, margin_before) = (debt(&mut ballast), margin(&mut ballast));
    let receipt = ballast
        .send_as(&keeper, Tag::TopUpTrading, &Places::new())
        .unwrap();
    println!("top_up_trading: {} CU", units(&receipt));
    let (orders, protected) = protection(&ballast, &receipt);
    assert_eq!(orders, [] as [OrderSent; 0]);
    assert_eq!(protected.remedy, Tag::TopUpTrading as u8);
    let Action::TopUpTrading { amount } = decided(&protected.before, &settings()) else {
        panic!("{protected:#?}");
    };
    let topped_up = base_units(amount);
    assert_eq!(protected.amount.get(), topped_up);
    assert_eq!(protected.queued, 0);

    // Kamino lent it, Phoenix took all of it, and none of the owner's own moved.
    assert!(debt(&mut ballast) >= debt_before + topped_up);
    assert_eq!(
        margin(&mut ballast),
        margin_before + i64::try_from(topped_up).unwrap()
    );
    assert_eq!(ballast.balance(&USDC_MINT), 0);
    let (before, after) = (
        margin_ratio(&protected.before.trading),
        margin_ratio(&protected.after.trading),
    );
    println!(
        "Phoenix: {before} → {after} bps of maintenance margin, ${} moved",
        topped_up / TOKEN
    );
    assert!(before < 60_000 && after >= 60_000, "{before} → {after}");

    // Back in the band: nothing more to do.
    let (error, logs) = refused(ballast.send_as(&keeper, Tag::TopUpTrading, &Places::new()));
    assert_eq!(error, code(BallastError::NotTriggered), "{logs:#?}");
}

/// An account close to the borrow cap of half its collateral's worth, so that Kamino lends
/// too little to answer a rally on Phoenix: the rule reduces the hedge.
pub(crate) const AT_THE_CAP: Plan = Plan {
    debt: 17_500 * TOKEN,
    margin: 2_000 * TOKEN,
    shorts: &[
        ("SOL", 6_000 * TOKEN),
        ("ETH", 2_000 * TOKEN),
        ("BTC", 2_000 * TOKEN),
    ],
};

/// The rally that takes [`AT_THE_CAP`] to a reduction.
pub(crate) const RALLY: Scale = Scale::percent(115);

/// Uncrosses every pinned market's book, as takers and Phoenix's uncross crank do on mainnet
/// while a price moves: a move of the fork's prices leaves the market makers' quotes past
/// orders resting at the old prices ([`a_reduction_on_a_crossed_book_pays_to_uncross_it`]).
pub(crate) fn uncross(ballast: &mut Ballast) {
    for symbol in SYMBOLS {
        ballast.fork.phoenix().uncross(symbol).unwrap();
    }
}

/// Threat: T-19, T-22, T-27, T-73, T-77.
#[test]
#[ignore = "needs the mainnet snapshot and the SBF build: make fork-test"]
pub(crate) fn a_rally_at_the_borrow_cap_reduces_the_hedge() {
    let mut ballast = set_up("autopilot: reduce", &AT_THE_CAP);
    let keeper = keeper();
    let held = positions(&mut ballast);

    ballast.fork.phoenix().scale_mark_prices(RALLY).unwrap();
    uncross(&mut ballast);
    let (error, logs) = refused(ballast.send_as(&keeper, Tag::TopUpTrading, &Places::new()));
    assert_eq!(error, code(BallastError::OtherRemedy), "{logs:#?}");

    // Each order's limit is Hawkeye's index worsened by the slippage the settings allow: the
    // program forms the index of the oracles' prices that `ViewBbo` reads
    // (`fork/tests/program_index.rs`), which the rally moved with the mark price.
    let max_slippage = Bps::new(settings().max_slippage.get());
    let limits: Vec<(u32, u64)> = SYMBOLS
        .iter()
        .map(|symbol| {
            let market = ballast.fork.phoenix().market(symbol).unwrap();
            let index = ballast
                .fork
                .phoenix()
                .bbo(&market)
                .unwrap()
                .index_price_ticks;
            let limit = price_limit(OrderSide::Buy, index, max_slippage);
            println!("{symbol}: index {index} ticks, a buy's limit {limit}");
            (market.asset_id, limit)
        })
        .collect();

    let receipt = ballast
        .send_as(&keeper, Tag::ReduceTrading, &Places::new())
        .unwrap();
    println!("reduce_trading, three markets: {} CU", units(&receipt));
    let (orders, protected) = protection(&ballast, &receipt);
    assert_eq!(protected.remedy, Tag::ReduceTrading as u8);
    let Action::ReduceTrading { fraction } = decided(&protected.before, &settings()) else {
        panic!("{protected:#?}");
    };
    assert_eq!(u32::from(protected.fraction_bps), fraction.get());
    assert_eq!(protected.amount.get(), 0);

    // One reduce-only buy per short, each closing at most the fraction, rounded up.
    assert_eq!(orders.len(), 3, "{orders:#?}");
    for (order, &(asset_id, limit)) in orders.iter().zip(&limits) {
        assert_eq!(order.asset_id.get(), asset_id, "{order:#?}");
        assert_eq!(order.side, OrderSide::Buy as u8, "{order:#?}");
        assert_eq!(order.price_limit.get(), limit, "{order:#?}");
    }
    let now = positions(&mut ballast);
    for (at, (before, after)) in held.iter().zip(&now).enumerate() {
        let closed = after - before;
        let most = (before.unsigned_abs() * u64::from(fraction.get())).div_ceil(10_000);
        println!("market {at}: {before} → {after} base lots, at most {most} closed");
        assert!(*after <= 0 && closed >= 0, "{before} → {after}");
        assert!(closed.unsigned_abs() <= most, "{closed} of at most {most}");
    }
    let (before, after) = (
        margin_ratio(&protected.before.trading),
        margin_ratio(&protected.after.trading),
    );
    println!(
        "Phoenix: {before} → {after} bps of maintenance margin, {} bps of each position closed",
        fraction.get()
    );
    assert!(after > before, "{before} → {after}");
}

/// A rally moves the market makers' quotes past orders resting on Phoenix's books at the old
/// prices. Phoenix uncrosses a book at the start of a taker's order, all of it whatever the
/// order's match limit, so a reduction on crossed books pays for uncrossing each: it costs
/// more than after Phoenix's uncross crank, and on books crossed deeply enough it runs out of
/// compute. A keeper uncrosses the books in transactions of their own first.
///
/// Threat: T-76, T-77, T-87.
#[test]
#[ignore = "needs the mainnet snapshot and the SBF build: make fork-test"]
pub(crate) fn a_reduction_on_a_crossed_book_pays_to_uncross_it() {
    let reduce = |uncrossed: bool| {
        let mut ballast = set_up("autopilot: crossed books", &AT_THE_CAP);
        ballast.fork.phoenix().scale_mark_prices(RALLY).unwrap();
        if uncrossed {
            uncross(&mut ballast);
        }
        ballast.send_as(&keeper(), Tag::ReduceTrading, &Places::new())
    };
    let after_crank = units(&reduce(true).unwrap());
    match reduce(false) {
        Ok(receipt) => {
            let crossed = units(&receipt);
            println!(
                "reduce_trading: {crossed} compute units on crossed books, {after_crank} after the crank"
            );
            assert!(crossed > after_crank, "{crossed} against {after_crank}");
        }
        Err(ForkError::Transaction {
            error:
                TransactionError::InstructionError(
                    _,
                    InstructionError::ProgramFailedToComplete
                    | InstructionError::ComputationalBudgetExceeded,
                ),
            ..
        }) => println!(
            "reduce_trading ran out of compute on crossed books; {after_crank} compute units after the crank"
        ),
        Err(other) => panic!("{other:?}"),
    }
}

/// An account close to the borrow cap, its hedge a short of SOL: a crash takes Kamino above its
/// trigger while the short gains, so the rule repays Kamino from the hedge.
pub(crate) const CLOSE_TO_THE_CAP: Plan = Plan {
    debt: 17_500 * TOKEN,
    margin: 2_000 * TOKEN,
    shorts: &[("SOL", 10_000 * TOKEN)],
};

/// Fills Phoenix's withdrawal budget, so that it pays a withdrawal at once.
pub(crate) fn fill_withdraw_budget(ballast: &mut Ballast) {
    let max_budget = ballast
        .fork
        .phoenix()
        .withdrawal_limits()
        .unwrap()
        .max_budget;
    ballast
        .fork
        .phoenix()
        .set_withdraw_budget(max_budget)
        .unwrap();
}

/// JLP and every market down 30%: Kamino rises above its trigger, a short gains.
pub(crate) fn crash(ballast: &mut Ballast) {
    ballast
        .fork
        .kamino()
        .scale_price(KaminoReserve::Jlp, Scale::percent(70))
        .unwrap();
    ballast
        .fork
        .phoenix()
        .scale_mark_prices(Scale::percent(70))
        .unwrap();
}

/// Threat: T-17, T-22, T-73.
#[test]
#[ignore = "needs the mainnet snapshot and the SBF build: make fork-test"]
pub(crate) fn a_crash_repays_kamino_from_the_hedges_profit() {
    let mut ballast = set_up("autopilot: repay", &CLOSE_TO_THE_CAP);
    let keeper = keeper();
    fill_withdraw_budget(&mut ballast);
    crash(&mut ballast);
    let (error, logs) = refused(ballast.send_as(&keeper, Tag::ReturnExcess, &Places::new()));
    assert_eq!(error, code(BallastError::OtherRemedy), "{logs:#?}");

    let debt_before = debt(&mut ballast);
    let receipt = ballast
        .send_as(&keeper, Tag::RepayLending, &Places::new())
        .unwrap();
    println!("repay_lending, paid at once: {} CU", units(&receipt));
    let (_, protected) = protection(&ballast, &receipt);
    assert_eq!(protected.remedy, Tag::RepayLending as u8);
    let Action::RepayLending { amount } = decided(&protected.before, &settings()) else {
        panic!("{protected:#?}");
    };
    let repaid = base_units(amount);
    assert_eq!((protected.amount.get(), protected.queued), (repaid, 0));
    assert!(debt(&mut ballast) + repaid <= debt_before + 1);
    assert_eq!(ballast.balance(&USDC_MINT), 0);
    let (before, after) = (
        utilization(&protected.before.lending),
        utilization(&protected.after.lending),
    );
    println!(
        "Kamino: {before} → {after} bps of the liquidation debt, ${} repaid",
        repaid / TOKEN
    );
    assert!(before > 7_500 && after < before, "{before} → {after}");
}

/// An account with margin at about 2500% of Phoenix's requirement, above the band's 1500%: the
/// rule returns the excess to Kamino.
pub(crate) const EXCESS_MARGIN: Plan = Plan {
    debt: 5_000 * TOKEN,
    margin: 5_000 * TOKEN,
    shorts: &[("SOL", 10_000 * TOKEN)],
};

/// `return_excess` with margin far above the band's maximum: Phoenix pays the withdrawal at
/// once, and the program repays Kamino's debt with it.
///
/// Threat: T-17, T-42, T-73.
#[test]
#[ignore = "needs the mainnet snapshot and the SBF build: make fork-test"]
pub(crate) fn excess_margin_repays_kamino() {
    let mut ballast = set_up("autopilot: excess", &EXCESS_MARGIN);
    let keeper = keeper();
    fill_withdraw_budget(&mut ballast);

    let debt_before = debt(&mut ballast);
    let receipt = ballast
        .send_as(&keeper, Tag::ReturnExcess, &Places::new())
        .unwrap();
    println!("return_excess, paid at once: {} CU", units(&receipt));
    let (_, protected) = protection(&ballast, &receipt);
    assert_eq!(protected.remedy, Tag::ReturnExcess as u8);
    let Action::ReturnExcess { amount } = decided(&protected.before, &settings()) else {
        panic!("{protected:#?}");
    };
    let returned = base_units(amount);
    assert_eq!((protected.amount.get(), protected.queued), (returned, 0));
    assert!(debt(&mut ballast) + returned <= debt_before + 1);
    let (before, after) = (
        margin_ratio(&protected.before.trading),
        margin_ratio(&protected.after.trading),
    );
    println!(
        "Phoenix: {before} → {after} bps of maintenance margin, ${} returned",
        returned / TOKEN
    );
    assert!(
        before > 150_000 && after >= 90_000 && after < before,
        "{before} → {after}"
    );
}

/// Threat: T-17, T-42, T-73.
#[test]
#[ignore = "needs the mainnet snapshot and the SBF build: make fork-test"]
pub(crate) fn a_queued_return_is_finished_once_phoenix_pays() {
    let mut ballast = set_up("autopilot: queued", &EXCESS_MARGIN);
    let keeper = keeper();
    let trader = ballast.trader();
    let max_budget = ballast
        .fork
        .phoenix()
        .withdrawal_limits()
        .unwrap()
        .max_budget;

    // With Phoenix's budget spent, the withdrawal waits in its queue: the account records it.
    ballast.fork.phoenix().set_withdraw_budget(0).unwrap();
    let debt_before = debt(&mut ballast);
    let receipt = ballast
        .send_as(&keeper, Tag::ReturnExcess, &Places::new())
        .unwrap();
    println!("return_excess, queued: {} CU", units(&receipt));
    let (_, protected) = protection(&ballast, &receipt);
    let requested = protected.amount.get();
    assert_eq!(protected.queued, 1);
    assert_eq!(
        ballast.fork.phoenix().queued_withdrawal(&trader).unwrap(),
        Some(requested)
    );
    let recorded = ballast.state().withdrawal.get().unwrap();
    assert_eq!(
        (recorded.amount, recorded.remedy),
        (requested, Tag::ReturnExcess as u8)
    );
    assert_eq!(debt(&mut ballast), debt_before);

    // While it waits, no remedy withdraws again. Counted as paid, the request leaves the
    // margin in the band; once the owner's deposit lifts it above, the rule's next return
    // waits for the first. There is nothing to finish yet.
    let (error, logs) = refused(ballast.send_as(&keeper, Tag::ReturnExcess, &Places::new()));
    assert_eq!(error, code(BallastError::NotTriggered), "{logs:#?}");
    ballast.fund(&USDC_MINT, 3_000 * TOKEN);
    ballast
        .send(Tag::DepositMargin, &Places::new(), &amount(3_000 * TOKEN))
        .unwrap();
    let (error, logs) = refused(ballast.send_as(&keeper, Tag::ReturnExcess, &Places::new()));
    assert_eq!(error, code(BallastError::WithdrawalPending), "{logs:#?}");
    let payout = Places::new().with(
        "payout_account",
        ballast.places.get("phoenix_usdc_account").unwrap(),
    );
    let (error, logs) = refused(ballast.send_as(&keeper, Tag::FinishWithdrawal, &payout));
    assert_eq!(error, code(BallastError::WithdrawalNotPaid), "{logs:#?}");

    // The owner closes the account's two token accounts, empty, as an owner may. With
    // Phoenix's budget back, the keeper's crank and finish create them again.
    for mint in [USDC_MINT, PHOENIX_USDC_MINT] {
        let token_account = ballast.token_account(&mint);
        ballast
            .send(
                Tag::CloseTokenAccount,
                &Places::new().with("token_account", token_account),
                &[],
            )
            .unwrap();
        assert!(ballast.fork.account(&token_account).is_none());
    }
    ballast
        .fork
        .phoenix()
        .set_withdraw_budget(max_budget)
        .unwrap();
    let receipt = crank_and_finish(&mut ballast, &keeper, &payout).unwrap();
    println!(
        "the token accounts, the crank and finish_withdrawal: {} CU in finish_withdrawal, {} \
         in the transaction, {} bytes",
        units(&receipt),
        receipt.compute_units,
        receipt.size
    );
    let finished: WithdrawalFinished = ballast.emitted(&receipt);
    assert_eq!(finished.caller, keeper.pubkey().to_bytes());
    assert_eq!(finished.remedy, Tag::ReturnExcess as u8);
    assert_eq!(
        (
            finished.requested.get(),
            finished.unwrapped.get(),
            finished.repaid.get()
        ),
        (requested, requested, requested)
    );
    assert_eq!(ballast.state().withdrawal.get(), None);
    assert_eq!(ballast.balance(&PHOENIX_USDC_MINT), 0);
    assert_eq!(ballast.balance(&USDC_MINT), 0);
    assert!(debt(&mut ballast) + requested <= debt_before + 1);

    let (error, logs) = refused(ballast.send_as(&keeper, Tag::FinishWithdrawal, &payout));
    assert_eq!(error, code(BallastError::NoPendingWithdrawal), "{logs:#?}");
}

/// The keeper's largest transaction (ADR 0012): it creates the account's two token accounts
/// unless they exist, runs Phoenix's crank, which pays the account's queued request into its
/// account of wrapped USDC, then `finish_withdrawal` naming `payout`, which unwraps the payout
/// and repays Kamino.
pub(crate) fn crank_and_finish(
    ballast: &mut Ballast,
    keeper: &Keypair,
    payout: &Places,
) -> Result<Receipt, ForkError> {
    let trader = ballast.trader();
    let wrapped = ballast.token_account(&PHOENIX_USDC_MINT);
    let crank = ballast
        .fork
        .phoenix()
        .consume_withdraw_queue_instruction(&trader, wrapped)
        .unwrap();
    let finish = ballast.instruction(
        Tag::FinishWithdrawal,
        &payout.clone().with("caller", keeper.pubkey()),
        &[],
    );
    let instructions = vec![
        ballast.create_token_account(&keeper.pubkey(), &USDC_MINT),
        ballast.create_token_account(&keeper.pubkey(), &PHOENIX_USDC_MINT),
        crank,
        finish,
    ];
    ballast.send_keepers(keeper, Tag::FinishWithdrawal.name(), instructions)
}

/// The composition guard reads the real instructions sysvar: an owner's instruction is not
/// among what a keeper needs, so a remedy refuses a transaction that holds one.
///
/// Threat: T-29.
#[test]
#[ignore = "needs the mainnet snapshot and the SBF build: make fork-test"]
fn a_remedy_refuses_a_transaction_with_anything_a_keeper_does_not_need() {
    let mut ballast = set_up("autopilot: guard", &FAR_FROM_THE_CAP);
    let keeper = keeper();
    ballast
        .fork
        .phoenix()
        .scale_mark_price("SOL", SOL_RALLY)
        .unwrap();

    let remedy = ballast.instruction(
        Tag::TopUpTrading,
        &Places::new().with("caller", keeper.pubkey()),
        &[],
    );
    let owners = ballast.instruction(
        Tag::UpdateSettings,
        &Places::new(),
        bytemuck::bytes_of(&settings()),
    );
    // The keeper pays and sends it with the keepers' table, as it sends a remedy; the
    // transaction would not fit in a packet without the table.
    let owner = ballast.owner.insecure_clone();
    let tables = [ballast.table.clone()];
    ballast.fund_keeper(&keeper);
    let (error, logs) = refused(ballast.fork.send_versioned(
        &keeper,
        &[compute_limit(), remedy, owners],
        &[&owner],
        &tables,
    ));
    assert_eq!(error, code(BallastError::ForeignInstruction), "{logs:#?}");
}

/// An account a lookup table loads is checked as one the message names (common check C9): a
/// keepers' table whose entry for the lending market holds another account, with the market's
/// bytes, makes the remedy name that other one, and the program refuses it as it refuses it
/// named in the message.
///
/// Threat: T-78.
#[test]
#[ignore = "needs the mainnet snapshot and the SBF build: make fork-test"]
fn an_account_a_table_loads_is_checked_as_any_other() {
    let mut ballast = set_up("autopilot: hostile table", &FAR_FROM_THE_CAP);
    let keeper = keeper();
    ballast
        .fork
        .phoenix()
        .scale_mark_price("SOL", SOL_RALLY)
        .unwrap();

    // The pinned market's bytes at another address, and a table with it in the market's place.
    let market = ballast.places.get("lending_market").unwrap();
    let fake = keypair("autopilot: hostile table: market").pubkey();
    let bytes = ballast.fork.account(&market).unwrap();
    ballast.fork.set_account(fake, bytes).unwrap();
    let addresses: Vec<Address> = ballast
        .table
        .addresses
        .iter()
        .map(|&entry| if entry == market { fake } else { entry })
        .collect();
    let hostile = ballast
        .fork
        .set_lookup_table(keypair("autopilot: hostile table").pubkey(), &addresses)
        .unwrap();

    let remedy = ballast.instruction(
        Tag::TopUpTrading,
        &Places::new()
            .with("caller", keeper.pubkey())
            .with("lending_market", fake),
        &[],
    );
    let instructions = [compute_limit(), compute_price(), remedy];
    // The hostile table loads the other account, in one byte; beside the keepers' table, the
    // message names it, in 32.
    let size = |table| transaction_size(&keeper.pubkey(), &instructions, &[table]).unwrap();
    assert_eq!(size(ballast.table.clone()) - size(hostile.clone()), 31);
    ballast.fund_keeper(&keeper);
    for table in [hostile, ballast.table.clone()] {
        let (error, logs) = refused(ballast.fork.send_versioned(
            &keeper,
            &instructions,
            &[],
            &[table],
        ));
        assert_eq!(error, code(KaminoError::WrongLendingMarket), "{logs:#?}");
    }

    // Neither changed anything: the remedy the rule calls for runs.
    ballast
        .send_as(&keeper, Tag::TopUpTrading, &Places::new())
        .unwrap();
}

/// The line the runtime logs where a program runs out of compute units inside its own code.
const EXCEEDED: &str = "exceeded CUs meter at BPF instruction";
/// The line the runtime logs where it stops keeping a transaction's logs.
const TRUNCATED: &str = "Log truncated";

/// Whether a transaction failed for want of compute units, as the keeper and the close-all CLI
/// read a simulation (the SDK's `ranOutOfCompute` in `packages/sdk/src/tx.ts`, which also
/// counts a simulation that used every unit):
/// the runtime's `ComputationalBudgetExceeded`, where the meter runs dry at a call; or
/// `ProgramFailedToComplete`, where it runs dry inside a program, with the line saying so, or
/// with the logs cut before that line could be kept.
fn ran_out_of_compute(error: &TransactionError, logs: &[String]) -> bool {
    match error {
        TransactionError::InstructionError(_, InstructionError::ComputationalBudgetExceeded) => {
            true
        }
        TransactionError::InstructionError(_, InstructionError::ProgramFailedToComplete) => logs
            .iter()
            .any(|log| log.ends_with(EXCEEDED) || log == TRUNCATED),
        _ => false,
    }
}

/// Sends `reduce_trading` as a keeper composes it, with a compute limit of `limit`.
fn reduce_within(
    ballast: &mut Ballast,
    keeper: &Keypair,
    limit: u32,
) -> Result<Receipt, ForkError> {
    ballast.fund_keeper(keeper);
    let reduce = ballast.instruction(
        Tag::ReduceTrading,
        &Places::new().with("caller", keeper.pubkey()),
        &[],
    );
    let budget = ComputeBudgetInstruction::set_compute_unit_limit(limit);
    let table = [ballast.table.clone()];
    ballast
        .fork
        .send_versioned(keeper, &[budget, compute_price(), reduce], &[], &table)
}

/// The keeper's answer to a reduction that runs out of compute on crossed books (ADR 0012,
/// "a crossed book"): Phoenix's uncross crank for each pinned market, each in a transaction
/// of its own, then the reduction again. A compute limit between what the reduction takes
/// after the crank (about 760,000 units) and on these crossed books stands for books crossed
/// deeper than a transaction holds; the reduction fails at it as it would at a transaction's
/// maximum, and the keeper reads the failure as it would there. How deep the books cross
/// comes from the snapshot's resting orders, so the test measures it on a copy of the fork.
///
/// Threat: T-87.
#[test]
#[ignore = "needs the mainnet snapshot and the SBF build: make fork-test"]
pub(crate) fn a_reduction_out_of_compute_lands_after_one_crank_per_market() {
    const DEEP: u32 = 900_000;
    /// A transaction's maximum.
    const MAX_COMPUTE: u32 = 1_400_000;
    let mut ballast = set_up("autopilot: out of compute", &AT_THE_CAP);
    ballast.fork.phoenix().scale_mark_prices(RALLY).unwrap();
    let keeper = keeper();

    let crossed = {
        let before = ballast.fork.clone();
        let receipt = reduce_within(&mut ballast, &keeper, MAX_COMPUTE).unwrap();
        ballast.fork = before;
        u32::try_from(receipt.compute_units).unwrap()
    };
    assert!(
        crossed > DEEP,
        "the crossed books take {crossed} compute units"
    );

    // Short of compute inside a program, and later, at a call with the logs cut: the keeper
    // reads both as a book to uncross.
    for limit in [DEEP, DEEP.midpoint(crossed)] {
        match reduce_within(&mut ballast, &keeper, limit) {
            Err(ForkError::Transaction { error, logs }) => assert!(
                ran_out_of_compute(&error, &logs),
                "a limit of {limit}: {error:?} {logs:#?}"
            ),
            other => panic!("a limit of {limit}: expected the reduction to fail, got {other:?}"),
        }
    }

    for symbol in SYMBOLS {
        let crank = ballast.fork.phoenix().crank_uncross(symbol).unwrap();
        println!(
            "{symbol}: the uncross crank used {} compute units",
            crank.compute_units
        );
    }
    let landed = reduce_within(&mut ballast, &keeper, DEEP).unwrap();
    assert!(!events(&landed).is_empty(), "the reduction acted");
    println!(
        "reduce_trading: {} compute units after one crank per market",
        units(&landed)
    );
}
