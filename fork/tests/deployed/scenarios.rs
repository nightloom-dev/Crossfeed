//! The autopilot through crashes and rallies (plan 3.6): two accounts side by side on one
//! fork, opened alike as the backtest opens a strategy of the first wave
//! (`ballast-backtest`), one protected by the autopilot, the other, the control, with it off.
//! Each minute the prices move, a liquidator tries both accounts on both venues, and then the
//! keeper runs the protected account's remedies as `apps/keeper` runs them. Phase 3 asks that
//! no venue liquidate the protected account while its portfolio is healthy, and that the
//! control account be liquidated where expected: by the venue its opening state says, near
//! the prices it says.
//!
//! The paths are coarse. A historical one follows the summary moves of an episode of
//! `docs/research/crash-scenarios-results.md` at a steady pace, without the wicks between; a
//! synthetic one moves every asset alike. A minute moves prices about as far as a minute of
//! the episodes' worst hours, so weeks pass in minutes and the keeper has one minute per step.
//! JLP moves as the basket of its measured weights (`Basket::JLP_WEIGHTS`), as the backtest
//! models it, and USDC stays at a dollar. On Phoenix the market makers' ladders of quotes move
//! with the mark and index prices, and the orders resting on the book at the old prices that a
//! move leaves crossed with them are matched against them, as the minute's takers and
//! Phoenix's uncross crank match them on mainnet: orders fill at the market makers' quotes
//! near the moved price.

use std::num::NonZeroU64;
use std::time::Duration;

use ballast_backtest::strategies::{self, Strategy};
use ballast_backtest::{Asset, Basket, PerAsset};
use ballast_fork::{
    Fork, ForkError, KaminoObligation, KaminoReserve, Keypair, ObligationHealth, Scale,
    Signer as _, keypair,
};
use ballast_math::{Bps, Mode, Settings};
use ballast_program::error::BallastError;
use ballast_program::instruction::Tag;
use ballast_program::state::SettingsData;
use ballast_program::venues::phoenix::address::{PHOENIX_USDC_MINT, USDC_MINT};
use phoenix_rise_ix::hawkeye::ViewMarginReturn;

use crate::account::{Ballast, Beside, address};
use crate::autopilot::{crank_and_finish, short};
use crate::client::{Places, TOKEN, amount, code, refused};

/// A step of a path: the keeper checks an account once a minute (ADR 0012).
const MINUTE: Duration = Duration::from_secs(60);
/// A price at opening, as a level: levels are billionths of the price at opening.
const ONE: u64 = 1_000_000_000;
/// A ratio's unit: basis points.
const BPS: u64 = 10_000;
/// Kamino's scaled values: dollars times 2^60.
const SF_ONE: u128 = 1 << 60;
/// How near the prices at which its opening state says a venue starts to liquidate the control
/// account the venue may start instead, in basis points of the prices: the interest and funding
/// of the scenario's minutes, and the venues' rounding.
const TOLERANCE: u64 = 50;
/// The most transactions the keeper sends for an account in a minute.
const ROUNDS: usize = 6;
/// The order in which the keeper asks about the remedies (`apps/keeper/src/remedies.ts`).
const PROBE_ORDER: [Tag; 4] = [
    Tag::TopUpTrading,
    Tag::ReduceTrading,
    Tag::RepayLending,
    Tag::ReturnExcess,
];
/// How much of the protected account's worth at opening it keeps through a scenario, in
/// basis points: its portfolio stays healthy, as the criterion supposes.
const HEALTHY: u64 = 9_000;
/// The liquidator on Phoenix closes one part in this many of a short at a time.
const LIQUIDATED_PART: u64 = 10;

/// `minutes` minutes, in each of which each asset's price moves by its basis points.
#[derive(Clone, Copy, Debug)]
struct Leg {
    minutes: u32,
    moves: PerAsset<i64>,
}

impl Leg {
    const fn new(minutes: u32, sol: i64, eth: i64, btc: i64) -> Self {
        Self {
            minutes,
            moves: PerAsset { sol, eth, btc },
        }
    }
}

/// January 2022 (`jan-2022`): SOL −55%, ETH −45% and BTC −31% to January 24; here in 20
/// minutes.
const JANUARY_2022: &[Leg] = &[Leg::new(20, -392, -294, -183)];

/// February 2026 (`feb-2026`): SOL −47%, ETH −43% and BTC −34% to February 6, here in 16
/// minutes, then SOL +35% in 10. The episode's summary gives no rebound of ETH or BTC: they stay
/// where they fell.
const FEBRUARY_2026: &[Leg] = &[Leg::new(16, -389, -345, -256), Leg::new(10, 305, 0, 0)];

/// Every asset alike, 2% a minute for 25 minutes: +64%.
const RALLY: &[Leg] = &[Leg::new(25, 200, 200, 200)];

/// Every asset alike, 2% a minute for 35 minutes: +100%.
const LONG_RALLY: &[Leg] = &[Leg::new(35, 200, 200, 200)];

/// Each asset's price as a level: billionths of its price at opening.
type Levels = PerAsset<u64>;

/// Every price at opening.
const OPENING: Levels = PerAsset {
    sol: ONE,
    eth: ONE,
    btc: ONE,
};

/// The levels after a minute of `leg`, each rounded down.
fn moved(levels: &Levels, leg: &Leg) -> Levels {
    PerAsset::from_fn(|asset| {
        let factor = u64::try_from(10_000 + leg.moves.get(asset)).unwrap();
        levels.get(asset) * factor / BPS
    })
}

/// The levels at the end of `path`.
fn end(path: &[Leg]) -> Levels {
    path.iter().fold(OPENING, |levels, leg| {
        (0..leg.minutes).fold(levels, |levels, _| moved(&levels, leg))
    })
}

/// An asset's weight in JLP ([`Basket::JLP_WEIGHTS`]), in basis points.
fn weight(asset: Asset) -> u64 {
    u64::from(Basket::JLP_WEIGHTS.get(asset).get())
}

/// JLP's level: its stable part at a dollar, each asset's part at that asset's level.
fn jlp(levels: &Levels) -> u64 {
    let crypto: u64 = Asset::ALL.iter().copied().map(weight).sum();
    let parts: u64 = Asset::ALL
        .iter()
        .map(|&asset| weight(asset) * levels.get(asset))
        .sum();
    ((BPS - crypto) * ONE + parts) / BPS
}

/// A minute of a path on the fork, prices moving from `from` to `to`: the clock a minute on, the
/// venues' prices published again as their keepers publish them, then each asset's mark and
/// index prices on Phoenix set to its level of `marks`, its mark at opening, its market makers'
/// quotes with them and its book uncrossed, and JLP's price on Kamino moved as its basket
/// moves.
fn tick(fork: &mut Fork, marks: &PerAsset<u64>, from: &Levels, to: &Levels) {
    fork.warp(MINUTE).unwrap();
    fork.kamino().restamp().unwrap();
    fork.phoenix().restamp().unwrap();
    for asset in Asset::ALL {
        if from.get(asset) == to.get(asset) {
            continue;
        }
        let symbol = asset.symbol();
        let now = fork.phoenix().mark_price(symbol).unwrap().ticks;
        let target = marks.get(asset) * to.get(asset) / ONE;
        fork.phoenix()
            .scale_mark_price(symbol, Scale::ratio(target, NonZeroU64::new(now).unwrap()))
            .unwrap();
        fork.phoenix().uncross(symbol).unwrap();
    }
    let (before, after) = (jlp(from), jlp(to));
    if before != after {
        fork.kamino()
            .scale_price(
                KaminoReserve::Jlp,
                Scale::ratio(after, NonZeroU64::new(before).unwrap()),
            )
            .unwrap();
    }
}

/// The account's obligation on Kamino.
fn obligation(ballast: &mut Ballast) -> KaminoObligation {
    let address = ballast.places.get("obligation").unwrap();
    ballast.fork.kamino().obligation(address).unwrap()
}

/// Kamino's view of the account.
fn lending(ballast: &mut Ballast) -> ObligationHealth {
    let obligation = obligation(ballast);
    ballast.fork.kamino().health(&obligation).unwrap()
}

/// Phoenix's view of the account.
fn trading(ballast: &mut Ballast) -> ViewMarginReturn {
    let trader = ballast.trader().address;
    ballast.fork.phoenix().margin(trader).unwrap()
}

/// A value Kamino scales by 2^60, in base units of USDC.
fn base_units(value_sf: u128) -> u64 {
    u64::try_from(value_sf * u128::from(TOKEN) / SF_ONE).unwrap()
}

/// Opens `strategy` in the account through the owner's instructions, as the backtest opens it
/// (`ballast_backtest::Opening`): JLP worth the capital times the leverage deposited on Kamino;
/// the USDC that bought the JLP beyond the capital borrowed and paid out, as Kamino Multiply
/// borrows it; a short of each asset JLP holds, worth its share of the JLP; and the margin, at
/// the opening's ratio of Phoenix's maintenance margin, borrowed too.
fn open(ballast: &mut Ballast, strategy: &Strategy) {
    let opening = &strategy.opening;
    let capital = u64::try_from(opening.capital.micros()).unwrap();
    let held = capital * u64::from(opening.leverage.get()) / BPS;
    let price = ballast
        .fork
        .kamino()
        .price(KaminoReserve::Jlp)
        .unwrap()
        .market_price_sf;
    let collateral = u64::try_from(u128::from(held) * SF_ONE / price).unwrap();
    let mint = ballast
        .places
        .get("collateral_liquidity_mint")
        .unwrap()
        .to_bytes();
    ballast.fund(&mint, collateral);
    ballast
        .send(Tag::DepositCollateral, &Places::new(), &amount(collateral))
        .unwrap();

    let worth = base_units(lending(ballast).collateral_value_sf);
    let shorts = PerAsset::from_fn(|asset| worth * weight(asset) / BPS);
    // A quarter of the shorts' worth: more margin than Phoenix asks to open them.
    let margin = Asset::ALL
        .iter()
        .map(|&asset| shorts.get(asset))
        .sum::<u64>()
        / 4;
    let bought = held - capital;
    ballast
        .send(Tag::Borrow, &Places::new(), &amount(bought + margin))
        .unwrap();
    if bought > 0 {
        pay_owner(ballast, bought);
    }
    ballast
        .send(Tag::DepositMargin, &Places::new(), &amount(margin))
        .unwrap();
    for asset in Asset::ALL {
        short(ballast, asset.symbol(), *shorts.get(asset));
    }

    // What is above the opening's ratio comes back from Phoenix and repays Kamino.
    let view = trading(ballast);
    let target = view.maintenance_margin_quote_lots * u64::from(opening.margin_ratio.get()) / BPS;
    let excess = u64::try_from(view.effective_collateral_quote_lots).unwrap() - target;
    ballast
        .send(Tag::WithdrawMargin, &Places::new(), &amount(excess))
        .unwrap();
    ballast
        .send(Tag::Repay, &Places::new(), &amount(excess))
        .unwrap();
}

/// Sends `paid` of the account's USDC to its owner's wallet.
fn pay_owner(ballast: &mut Ballast, paid: u64) {
    let owner = ballast.owner.pubkey();
    let wallet = ballast
        .fork
        .set_token_balance(&owner, &address(&USDC_MINT), 0)
        .unwrap();
    let to_owner = Places::new()
        .with("source", ballast.places.get("usdc_account").unwrap())
        .with("destination", wallet);
    ballast
        .send(Tag::WithdrawTokens, &to_owner, &amount(paid))
        .unwrap();
}

/// What the account is worth: its collateral on Kamino less its debt, its collateral and the
/// unrealized profit of its positions on Phoenix, and the USDC it holds, in base units of USDC.
fn worth(ballast: &mut Ballast) -> i128 {
    let lending = lending(ballast);
    let trading = trading(ballast);
    i128::from(base_units(lending.collateral_value_sf)) - i128::from(lending.usdc_debt)
        + i128::from(trading.collateral_quote_lots)
        + i128::from(trading.unrealized_pnl_quote_lots)
        + i128::from(ballast.balance(&USDC_MINT))
        + i128::from(ballast.balance(&PHOENIX_USDC_MINT))
}

/// What the control account's opening state says of where each venue starts to liquidate it.
#[derive(Clone, Copy, Debug)]
struct Model {
    /// Kamino's debt value over its liquidation limit at opening: the level of JLP's price at
    /// which the limit, which moves with it, falls to the debt.
    jlp: u64,
    /// Phoenix's equity, in base units of USDC.
    equity: i64,
    /// Phoenix's maintenance margin.
    maintenance: u64,
    /// Each short's worth at its market's mark price.
    shorts: PerAsset<u64>,
}

impl Model {
    /// The model of the account's opening state.
    fn of(ballast: &mut Ballast) -> Self {
        let lending = lending(ballast);
        let trading = trading(ballast);
        let trader = ballast.trader();
        let phoenix = &mut ballast.fork.phoenix();
        let shorts = PerAsset::from_fn(|asset| {
            let symbol = asset.symbol();
            let tick_size = phoenix.market(symbol).unwrap().tick_size;
            let mark = phoenix.mark_price(symbol).unwrap().ticks;
            let lots = phoenix.position(&trader, symbol).unwrap();
            assert!(lots < 0, "{symbol}: {lots} base lots");
            lots.unsigned_abs() * mark * tick_size
        });
        Self {
            jlp: u64::try_from(
                lending.debt_value_sf * u128::from(ONE) / lending.liquidation_limit_sf,
            )
            .unwrap(),
            equity: trading.effective_collateral_quote_lots,
            maintenance: trading.maintenance_margin_quote_lots,
            shorts,
        }
    }

    /// Whether Kamino liquidates the account at `levels`: once JLP's price falls to the
    /// model's level of it. `None` within [`TOLERANCE`] of it.
    fn kamino(&self, levels: &Levels) -> Option<bool> {
        let level = u128::from(jlp(levels)) * u128::from(BPS);
        let at = u128::from(self.jlp);
        if level <= at * u128::from(BPS - TOLERANCE) {
            Some(true)
        } else if level >= at * u128::from(BPS + TOLERANCE) {
            Some(false)
        } else {
            None
        }
    }

    /// Whether Phoenix liquidates the account at `levels`: once its equity, less what the
    /// shorts lost, falls to its maintenance margin, which moves with the shorts' worth. `None`
    /// within [`TOLERANCE`] of the prices.
    fn phoenix(&self, levels: &Levels) -> Option<bool> {
        let opened: i128 = Asset::ALL
            .iter()
            .map(|&asset| i128::from(*self.shorts.get(asset)))
            .sum();
        let now: i128 = Asset::ALL
            .iter()
            .map(|&asset| {
                i128::from(*self.shorts.get(asset)) * i128::from(*levels.get(asset))
                    / i128::from(ONE)
            })
            .sum();
        let equity = i128::from(self.equity) - (now - opened);
        let maintenance = i128::from(self.maintenance) * now / opened;
        let tolerance = now * i128::from(TOLERANCE) / i128::from(BPS);
        if equity - maintenance <= -tolerance {
            Some(true)
        } else if equity - maintenance >= tolerance {
            Some(false)
        } else {
            None
        }
    }

    /// The level of every asset alike at which Phoenix starts to liquidate the account.
    fn phoenix_level(&self) -> u64 {
        let opened: i128 = Asset::ALL
            .iter()
            .map(|&asset| i128::from(*self.shorts.get(asset)))
            .sum();
        let level = (i128::from(self.equity) + opened) * i128::from(ONE)
            / (opened + i128::from(self.maintenance));
        u64::try_from(level).unwrap()
    }
}

/// A venue.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Venue {
    Kamino,
    Phoenix,
}

/// What the venues said of an account in a minute, and what a liquidator could do there.
#[derive(Clone, Debug)]
struct Seen {
    /// Kamino's debt value over its liquidation limit, in basis points.
    utilization: u128,
    /// Phoenix's equity over its maintenance margin, in basis points.
    margin_ratio: i64,
    /// Each venue's view: whether it may liquidate the account.
    liquidatable: Vec<Venue>,
    /// The venues where the liquidator liquidated part of it.
    liquidated: Vec<Venue>,
}

/// Reads both venues' views of the account, then has a liquidator try each venue. Each lets it
/// liquidate part of the account exactly when its view says it may.
fn liquidator(ballast: &mut Ballast) -> Seen {
    let lending = lending(ballast);
    let trading = trading(ballast);
    let mut liquidatable = Vec::new();
    if lending.is_liquidatable() {
        liquidatable.push(Venue::Kamino);
    }
    if trading.is_liquidatable == 1 {
        liquidatable.push(Venue::Phoenix);
    }
    let mut liquidated = Vec::new();
    if liquidate_on_kamino(ballast, lending.usdc_debt) {
        liquidated.push(Venue::Kamino);
    }
    if liquidate_on_phoenix(ballast) {
        liquidated.push(Venue::Phoenix);
    }
    assert_eq!(liquidated, liquidatable, "{lending:?}, {trading:?}");
    let maintenance = i64::try_from(trading.maintenance_margin_quote_lots.max(1)).unwrap();
    Seen {
        utilization: lending.debt_value_sf * u128::from(BPS) / lending.liquidation_limit_sf,
        margin_ratio: trading.effective_collateral_quote_lots * 10_000 / maintenance,
        liquidatable,
        liquidated,
    }
}

/// A liquidator's attempt to repay the account's debt on Kamino for its JLP: whether Kamino let
/// it repay part. Kamino refuses an obligation that is healthy, as such; one that owes nothing
/// leaves a liquidator nothing to repay.
fn liquidate_on_kamino(ballast: &mut Ballast, debt: u64) -> bool {
    if debt == 0 {
        return false;
    }
    let liquidator = keypair("scenarios: liquidator");
    ballast
        .fork
        .set_token_balance(&liquidator.pubkey(), &address(&USDC_MINT), debt)
        .unwrap();
    let obligation = obligation(ballast);
    match ballast
        .fork
        .kamino()
        .liquidate(&obligation, &liquidator, debt)
    {
        Ok(liquidation) => {
            assert!(liquidation.repaid > 0, "{liquidation:?}");
            true
        }
        Err(ForkError::Transaction { logs, .. }) => {
            assert!(logged(&logs, "ObligationHealthy"), "{logs:#?}");
            false
        }
        Err(other) => panic!("{other:?}"),
    }
}

/// A liquidator's attempt to close a tenth of the account's largest short on Phoenix by a market
/// buy no worse than 20% above its mark price: whether Phoenix would liquidate the account.
/// Phoenix refuses a trader above its maintenance margin, as such. It also refuses the market
/// order for a trader it counts as underwater, whom its own backstop takes over instead: how
/// deep the book is past the threshold comes from the snapshot, so that counts as liquidated.
/// A tenth tells whether Phoenix would liquidate the account, which is what a scenario asks,
/// and leaves the control account to go on as a liquidator working in parts would leave it.
fn liquidate_on_phoenix(ballast: &mut Ballast) -> bool {
    let trader = ballast.trader();
    let liquidator = keypair("scenarios: liquidator");
    let phoenix = &mut ballast.fork.phoenix();
    let Some((symbol, lots)) = Asset::ALL
        .iter()
        .map(|asset| {
            let symbol = asset.symbol();
            let lots = phoenix.position(&trader, symbol).unwrap();
            let mark = phoenix.mark_price(symbol).unwrap().ticks;
            let tick_size = phoenix.market(symbol).unwrap().tick_size;
            (symbol, lots, lots.unsigned_abs() * mark * tick_size)
        })
        .filter(|&(_, lots, _)| lots < 0)
        .max_by_key(|&(_, _, worth)| worth)
        .map(|(symbol, lots, _)| (symbol, lots))
    else {
        return false;
    };
    let limit = phoenix.mark_price(symbol).unwrap().ticks * 12 / 10;
    let part = (lots.unsigned_abs() / LIQUIDATED_PART).max(1);
    match phoenix.liquidate_via_market_order(&liquidator, &trader, symbol, part, limit) {
        Ok(_) => {
            let left = phoenix.position(&trader, symbol).unwrap();
            assert!(lots < left && left <= 0, "{symbol}: {lots} → {left}");
            true
        }
        Err(ForkError::Transaction { logs, .. })
            if logged(&logs, "LiquidationLiquidateeUnderwater") =>
        {
            true
        }
        Err(ForkError::Transaction { logs, .. }) => {
            assert!(
                logged(&logs, "LiquidationPositionNotLiquidatable"),
                "{logs:#?}"
            );
            false
        }
        Err(other) => panic!("{other:?}"),
    }
}

fn logged(logs: &[String], text: &str) -> bool {
    logs.iter().any(|line| line.contains(text))
}

/// What the keeper's probe of an account found (`apps/keeper/src/probe.ts`).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Probe {
    /// It sent this remedy, and it ran.
    Ran(Tag),
    /// The rule has nothing to do.
    InBand,
    /// The remedy the rule names waits for the account's pending withdrawal.
    Waiting,
    /// The autopilot is off.
    Off,
}

/// Asks the program about each remedy in the keeper's order, as the keeper does, by sending it:
/// the first that runs, or what ended the asking. Any other refusal fails the test, as the keeper
/// reports it broken.
fn probe(ballast: &mut Ballast, keeper: &Keypair) -> Probe {
    for tag in PROBE_ORDER {
        let sent = ballast.send_as(keeper, tag, &Places::new());
        if sent.is_ok() {
            return Probe::Ran(tag);
        }
        let (error, logs) = refused(sent);
        if error == code(BallastError::OtherRemedy) {
            continue;
        }
        if error == code(BallastError::NotTriggered) {
            return Probe::InBand;
        }
        if error == code(BallastError::WithdrawalPending) {
            return Probe::Waiting;
        }
        assert_eq!(
            error,
            code(BallastError::AutopilotOff),
            "{}: {logs:#?}",
            tag.name()
        );
        return Probe::Off;
    }
    panic!("each remedy names another")
}

/// The keeper's minute on the protected account: the remedies the rule names until it has
/// nothing to do, and the second step of a withdrawal Phoenix queued, once Phoenix's queue pays
/// it. What ran, in order.
fn keeper_minute(ballast: &mut Ballast, keeper: &Keypair) -> Vec<Tag> {
    let mut ran = Vec::new();
    for _ in 0..ROUNDS {
        match probe(ballast, keeper) {
            Probe::Ran(tag) => {
                ran.push(tag);
                continue;
            }
            Probe::Off => panic!("the protected account's autopilot is off"),
            Probe::InBand | Probe::Waiting => {}
        }
        if ballast.state().withdrawal.get().is_none() || !finish(ballast, keeper) {
            return ran;
        }
        ran.push(Tag::FinishWithdrawal);
    }
    panic!("{ROUNDS} transactions in a minute, and the rule still names a remedy: {ran:?}")
}

/// The second step of the account's withdrawal, as the keeper runs it
/// (`apps/keeper/src/withdrawal.ts`): `finish_withdrawal`, and while Phoenix's queue still holds
/// the request, Phoenix's crank and `finish_withdrawal` in one transaction. Whether it finished.
fn finish(ballast: &mut Ballast, keeper: &Keypair) -> bool {
    let payout = Places::new().with(
        "payout_account",
        ballast.places.get("phoenix_usdc_account").unwrap(),
    );
    let not_paid = code(BallastError::WithdrawalNotPaid);
    let sent = ballast.send_as(keeper, Tag::FinishWithdrawal, &payout);
    if sent.is_ok() {
        return true;
    }
    let (error, logs) = refused(sent);
    assert_eq!(error, not_paid, "{logs:#?}");
    let sent = crank_and_finish(ballast, keeper, &payout);
    if sent.is_ok() {
        return true;
    }
    let (error, logs) = refused(sent);
    assert_eq!(error, not_paid, "{logs:#?}");
    false
}

/// Two accounts of a strategy side by side on one fork, along a path.
struct Scenario {
    /// Names the accounts.
    name: &'static str,
    /// What both accounts open.
    strategy: Strategy,
    /// How prices move, a minute at a time.
    path: &'static [Leg],
    /// The venue the control account's opening state says liquidates it, if one does.
    liquidates: Option<Venue>,
    /// Remedies the keeper runs on the protected account along the path, each at least once.
    remedies: &'static [Tag],
    /// The minute in which Phoenix's withdrawal budget runs dry as other traders withdraw, if it
    /// does: the protected account's withdrawals of that minute wait in Phoenix's queue.
    budget_dry_at: Option<u32>,
}

/// A level, or a ratio in basis points, as a percentage.
fn percent(value: u128, unit: u128) -> String {
    let tenths = value * 1_000 / unit;
    format!("{}.{}%", tenths / 10, tenths % 10)
}

/// The minute in which a venue first liquidated the control account, the prices then, and the
/// venues that did.
type Liquidation = (u32, Levels, Vec<Venue>);

/// Runs `scenario`: both accounts opened, then each minute of its path.
fn run(scenario: &Scenario) {
    let (mut ballast, mut control) = open_both(scenario);
    let model = ballast.acting_as(&mut control, Model::of);
    let keeper = keypair("scenarios: keeper");
    let marks = PerAsset::from_fn(|asset| {
        ballast
            .fork
            .phoenix()
            .mark_price(asset.symbol())
            .unwrap()
            .ticks
    });
    let worth_at_opening = worth(&mut ballast);
    println!(
        "{}, {}: worth ${}; the control account's opening state says Kamino liquidates it at JLP \
         {}, Phoenix at every asset {}",
        scenario.name,
        scenario.strategy.key,
        worth_at_opening / i128::from(TOKEN),
        percent(model.jlp.into(), ONE.into()),
        percent(model.phoenix_level().into(), ONE.into()),
    );
    println!(
        "min    SOL    ETH    BTC    JLP | protected: Kamino Phoenix remedies | control: Kamino Phoenix"
    );

    let mut levels = OPENING;
    let mut minute = 0;
    let mut liquidated: Option<Liquidation> = None;
    let mut ran = Vec::new();
    for leg in scenario.path {
        for _ in 0..leg.minutes {
            minute += 1;
            let next = moved(&levels, leg);
            tick(&mut ballast.fork, &marks, &levels, &next);
            levels = next;
            if scenario.budget_dry_at == Some(minute) {
                ballast.fork.phoenix().set_withdraw_budget(0).unwrap();
            }

            // The prices moved: a liquidator tries both accounts before the keeper acts, and the
            // protected account again after.
            let protected = liquidator(&mut ballast);
            assert!(
                protected.liquidatable.is_empty(),
                "minute {minute}: the protected account is liquidatable: {protected:?}"
            );
            let control_seen = liquidated.is_none().then(|| {
                let seen = ballast.acting_as(&mut control, |account| {
                    watch_control(account, &model, minute, &levels)
                });
                if !seen.liquidated.is_empty() {
                    liquidated = Some((minute, levels, seen.liquidated.clone()));
                }
                seen
            });
            let remedies = keeper_minute(&mut ballast, &keeper);
            let after = liquidator(&mut ballast);
            assert!(
                after.liquidatable.is_empty(),
                "minute {minute}: the protected account is liquidatable after {remedies:?}: \
                 {after:?}"
            );
            println!(
                "{}",
                row(minute, &levels, &after, &remedies, control_seen.as_ref())
            );
            ran.extend(remedies);
        }
    }
    judge(
        scenario,
        &mut ballast,
        liquidated.as_ref(),
        &ran,
        worth_at_opening,
    );
}

/// Both accounts of `scenario` opened alike on one fork: the protected one, and beside it the
/// control, whose autopilot the keeper finds off.
fn open_both(scenario: &Scenario) -> (Ballast, Beside) {
    let strategy = &scenario.strategy;
    let protecting = SettingsData::from(&strategy.settings);
    let off = SettingsData::from(&Settings {
        mode: Mode::Off,
        ..strategy.settings
    });
    let mut ballast = Ballast::new(&format!("scenarios: {}: protected", scenario.name));
    ballast.open(&protecting);
    open(&mut ballast, strategy);
    let mut control = ballast.beside(&format!("scenarios: {}: control", scenario.name), &off);
    ballast.acting_as(&mut control, |account| open(account, strategy));
    let keeper = keypair("scenarios: keeper");
    assert_eq!(
        ballast.acting_as(&mut control, |account| probe(account, &keeper)),
        Probe::Off
    );
    (ballast, control)
}

/// A liquidator's minute on the control account, checked against what its opening state says
/// of each venue at `levels`.
fn watch_control(control: &mut Ballast, model: &Model, minute: u32, levels: &Levels) -> Seen {
    let seen = liquidator(control);
    for (venue, says) in [
        (Venue::Kamino, model.kamino(levels)),
        (Venue::Phoenix, model.phoenix(levels)),
    ] {
        if let Some(says) = says {
            assert_eq!(
                seen.liquidatable.contains(&venue),
                says,
                "minute {minute}: {venue:?} on the control account, at {levels:?}: {seen:?}, \
                 {model:?}"
            );
        }
    }
    seen
}

/// A minute's line of the table: the prices, the protected account after the keeper's minute
/// and what the keeper ran, and the control account, until a venue liquidated it.
fn row(
    minute: u32,
    levels: &Levels,
    after: &Seen,
    remedies: &[Tag],
    control: Option<&Seen>,
) -> String {
    let ratio = |seen: &Seen| {
        percent(
            u128::try_from(seen.margin_ratio.max(0)).unwrap(),
            BPS.into(),
        )
    };
    let control = control.map_or_else(
        || "liquidated".to_owned(),
        |seen| {
            let liquidated = if seen.liquidated.is_empty() {
                String::new()
            } else {
                format!(" liquidated by {:?}", seen.liquidated)
            };
            format!(
                "{:>6} {:>7}{liquidated}",
                percent(seen.utilization, BPS.into()),
                ratio(seen)
            )
        },
    );
    format!(
        "{minute:>3} {:>6} {:>6} {:>6} {:>6} | {:>16} {:>7} {:<8} | {control}",
        percent(levels.sol.into(), ONE.into()),
        percent(levels.eth.into(), ONE.into()),
        percent(levels.btc.into(), ONE.into()),
        percent(jlp(levels).into(), ONE.into()),
        percent(after.utilization, BPS.into()),
        ratio(after),
        remedies
            .iter()
            .map(|tag| tag.name())
            .collect::<Vec<_>>()
            .join(","),
    )
}

/// The end of `scenario`: the control account liquidated by the venue its opening state named,
/// if any; on the protected account, the keeper ran what the scenario needs, its portfolio
/// stayed healthy, and it holds no USDC idle.
fn judge(
    scenario: &Scenario,
    ballast: &mut Ballast,
    liquidated: Option<&Liquidation>,
    ran: &[Tag],
    worth_at_opening: i128,
) {
    assert_eq!(
        liquidated.map(|(_, _, venues)| venues.clone()),
        scenario.liquidates.map(|venue| vec![venue]),
        "{liquidated:?}"
    );
    for remedy in scenario.remedies {
        assert!(ran.contains(remedy), "{} never ran: {ran:?}", remedy.name());
    }
    let worth_at_end = worth(ballast);
    println!(
        "the protected account's worth: ${} → ${}; {} transactions of the keeper",
        worth_at_opening / i128::from(TOKEN),
        worth_at_end / i128::from(TOKEN),
        ran.len()
    );
    assert!(
        worth_at_end * i128::from(BPS) >= worth_at_opening * i128::from(HEALTHY),
        "${worth_at_opening} → ${worth_at_end}"
    );
    if ballast.state().withdrawal.get().is_none() {
        assert_eq!(ballast.balance(&USDC_MINT), 0);
        assert_eq!(ballast.balance(&PHOENIX_USDC_MINT), 0);
    }
}

/// The paths reach the moves their episodes' summaries give, to half a percent.
#[test]
fn the_paths_move_as_their_episodes_say() {
    let near = |level: u64, percent: u64| level.abs_diff(percent * ONE / 100) <= ONE / 200;
    let january = end(JANUARY_2022);
    assert!(near(january.sol, 45), "{january:?}");
    assert!(near(january.eth, 55), "{january:?}");
    assert!(near(january.btc, 69), "{january:?}");
    let fall = end(&FEBRUARY_2026[..1]);
    assert!(near(fall.sol, 53), "{fall:?}");
    assert!(near(fall.eth, 57), "{fall:?}");
    assert!(near(fall.btc, 66), "{fall:?}");
    let rebound = end(FEBRUARY_2026);
    assert!(near(rebound.sol * ONE / fall.sol, 135), "{rebound:?}");
    assert_eq!((rebound.eth, rebound.btc), (fall.eth, fall.btc));
    assert!(near(end(RALLY).sol, 164));
    assert!(near(end(LONG_RALLY).sol, 200));
    // JLP: its stable part stays at a dollar.
    assert_eq!(jlp(&OPENING), ONE);
    assert_eq!(jlp(&PerAsset::default()), 3_770 * ONE / BPS);
}

/// January 2022 at twice the capital: the crash takes JLP down 31%. Kamino liquidates the control
/// account; the protected account's shorts pay its debt down as they gain. Phoenix's budget runs
/// dry in the twelfth minute, and a withdrawal waits in its queue until the keeper's crank.
///
/// Threat: T-36, T-45, T-81.
#[test]
#[ignore = "needs the mainnet snapshot and the SBF build: make fork-test"]
fn a_crash_like_january_2022_at_twice_the_capital() {
    run(&Scenario {
        name: "january 2022",
        strategy: strategies::jlp(Bps::new(20_000)),
        path: JANUARY_2022,
        liquidates: Some(Venue::Kamino),
        remedies: &[Tag::ReturnExcess, Tag::FinishWithdrawal],
        budget_dry_at: Some(12),
    });
}

/// February 2026 at the capital, the default: neither venue liquidates the control account, whose
/// debt is small and whose shorts gain; the protected account's shorts pay its debt down, and its
/// margin is topped up on the rebound.
///
/// Threat: T-36, T-45, T-81.
#[test]
#[ignore = "needs the mainnet snapshot and the SBF build: make fork-test"]
fn a_crash_and_rebound_like_february_2026() {
    run(&Scenario {
        name: "february 2026",
        strategy: strategies::jlp(Bps::ONE),
        path: FEBRUARY_2026,
        liquidates: None,
        remedies: &[Tag::ReturnExcess],
        budget_dry_at: None,
    });
}

/// A rally at the capital: Phoenix liquidates the control account's shorts; the protected account
/// borrows against its JLP, which the rally lifts, to top its margin up.
///
/// Threat: T-36, T-45, T-81.
#[test]
#[ignore = "needs the mainnet snapshot and the SBF build: make fork-test"]
fn a_rally_at_the_capital() {
    run(&Scenario {
        name: "rally",
        strategy: strategies::jlp(Bps::ONE),
        path: RALLY,
        liquidates: Some(Venue::Phoenix),
        remedies: &[Tag::TopUpTrading],
        budget_dry_at: None,
    });
}

/// A longer rally at twice the capital: Phoenix liquidates the control account's shorts; the
/// protected account borrows to its cap, then reduces its shorts.
///
/// Threat: T-36, T-45, T-81.
#[test]
#[ignore = "needs the mainnet snapshot and the SBF build: make fork-test"]
fn a_long_rally_at_twice_the_capital() {
    run(&Scenario {
        name: "long rally",
        strategy: strategies::jlp(Bps::new(20_000)),
        path: LONG_RALLY,
        liquidates: Some(Venue::Phoenix),
        remedies: &[Tag::TopUpTrading, Tag::ReduceTrading],
        budget_dry_at: None,
    });
}
