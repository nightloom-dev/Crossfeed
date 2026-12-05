//! `reduce_trading` on the host (ADR 0009): the orders it sends when the rule reduces, the
//! checks after them, its events, and when it refuses.
//!
//! Off-chain Phoenix fills nothing: a test says what Hawkeye's views return before and after,
//! as if the orders had filled ([`TestEnv::will_return`]). The markets' oracle prices are in
//! Phoenix's perp asset map, one of the reduction's accounts. The orders themselves are checked
//! against Phoenix's builders in `tests/phoenix`; what Phoenix fills, and the index Hawkeye
//! reports beside the program's, need the venue: the fork, with an SBF build (ADR 0003).
#![allow(
    clippy::indexing_slicing,
    clippy::unwrap_used,
    reason = "test fixtures: a bad index or a fixture that does not build is a test bug, and \
              panics"
)]

mod common;

use ballast_math::{DeleverageOrder, Mode, Settings};
use ballast_program::error::BallastError;
use ballast_program::events::{
    DecisionHealth, Event, HealthKind, OrderAction, OrderSent, Protected,
};
use ballast_program::guard;
use ballast_program::instruction::Tag;
use ballast_program::state::{BallastAccount, PendingWithdrawal};
use ballast_program::venues::kamino::KLEND_PROGRAM_ID;
use ballast_program::venues::phoenix::PhoenixError;
use ballast_program::venues::phoenix::address::ETERNAL;
use ballast_program::venues::phoenix::asset_map::{ASSET_MAP_LEN, OraclePrice, Oracles};
use ballast_program::venues::phoenix::reduce::INDEX_PRICE_MAX_AGE_SLOTS;
use common::autopilot::{
    self, ABOVE_TRIGGER, AT_CAP, HEDGE_REDUCED, HEDGED, HEDGED_IN_BAND, INDEX_PRICES, KEEPER,
    REDUCED, Trader, Venues, our_request,
};
use common::fixtures::{ACCOUNT, event, program, read, settings, without_arguments};
use common::phoenix::{self as phoenix_fixtures, MARKETS};
use common::{Account, Entry, NO_EVENTS, Outcome, TestEnv, run};
use klend_interface::discriminators as klend;
use phoenix_rise_ix::discriminants::PhoenixInstruction;
use pinocchio::program_error::ProgramError;
use pinocchio::pubkey::Pubkey;

const NOW: i64 = 1_765_000_000;
const TAG: Tag = Tag::ReduceTrading;

/// A dollar of USDC, in base units: the unit of a decision.
const USDC: i64 = 1_000_000;

/// Runs the reduction on `accounts`, Hawkeye's views returning each of `views` in turn.
fn reduce(accounts: &[Account], views: &[Vec<u8>]) -> Outcome {
    let env = TestEnv::at(NOW);
    phoenix_fixtures::will_view(&env, views);
    let entries: Vec<Entry> = accounts.iter().cloned().map(Entry::from).collect();
    run(&entries, &without_arguments(TAG), &env)
}

/// The reduction's accounts with `venues`.
fn accounts_with(venues: &Venues) -> Vec<Account> {
    autopilot::accounts(TAG, venues)
}

/// Where the reduction takes the account named `name`.
fn place(name: &str) -> usize {
    TAG.accounts()
        .iter()
        .position(|spec| spec.name == name)
        .unwrap()
}

/// Asserts that `outcome` is refused with `error`, changed nothing of `accounts`, and emitted
/// nothing.
fn assert_refused(outcome: &Outcome, accounts: &[Account], error: impl Into<ProgramError>) {
    assert_eq!(outcome.result, Err(error.into()));
    assert_eq!(outcome.accounts, accounts);
    assert_eq!(outcome.events, NO_EVENTS);
}

/// The account's state with `edit` made to it, both venues open.
fn opened_with(edit: impl FnOnce(&mut BallastAccount)) -> BallastAccount {
    let mut state = autopilot::opened();
    edit(&mut state);
    state
}

/// The decision's trading health, in whole dollars of USDC: equity and maintenance margin.
fn trading_dollars(health: &DecisionHealth) -> [i64; 2] {
    [
        health.trading.equity.get(),
        health.trading.maintenance.get(),
    ]
    .map(|units| units / USDC)
}

/// An order an event records: its market's asset, its side (0 buy, 1 sell), its size in base
/// lots and its price limit in ticks.
fn order(event: &OrderSent) -> (u32, u8, u64, u64) {
    (
        event.asset_id.get(),
        event.side,
        event.base_lots.get(),
        event.price_limit.get(),
    )
}

#[test]
fn a_reduction_sells_longs_buys_back_shorts_and_emits_each_order() {
    let accounts = accounts_with(&Venues::at(TAG, AT_CAP));
    let outcome = reduce(&accounts, &autopilot::reduction_views(&HEDGED, &REDUCED));
    assert_eq!(outcome.result, Ok(()));
    assert_eq!(outcome.unread_return_data, 0);

    // An event for each order, in the configuration's order, then the remedy's.
    assert_eq!(outcome.events.len(), 3);
    let sol: OrderSent = event(&outcome.events[0]);
    let eth: OrderSent = event(&outcome.events[1]);
    let protected: Protected = event(&outcome.events[2]);
    for sent in [&sol, &eth] {
        assert_eq!(sent.header.discriminator, OrderSent::DISCRIMINATOR);
        assert_eq!(sent.header.account, ACCOUNT);
        assert_eq!(sent.action, OrderAction::Reduced as u8);
        // A reduce-only order records no health: the reduction checks the venue after all of
        // them.
        assert_eq!(sent.health.kind, HealthKind::None as u8);
    }
    assert_eq!(protected.header.discriminator, Protected::DISCRIMINATOR);
    // The account's events so far: `create_account`'s was the first.
    let seqs = [&sol.header, &eth.header, &protected.header].map(|header| header.seq.get());
    assert_eq!(seqs, [2, 3, 4]);

    // The rule closes 45.08% of each position, rounded up to a lot. SOL: 451 of the 1,000 lots
    // long sold, at no less than its index price of 16,000 less the slippage of 0.5%. ETH: 181
    // of the 400 lots short bought back, at no more than 3,000 plus 0.5%. BTC: no position, no
    // order.
    assert_eq!(protected.fraction_bps.get(), 4_508);
    assert_eq!(order(&sol), (MARKETS[0].asset_id, 1, 451, 15_920));
    assert_eq!(order(&eth), (MARKETS[2].asset_id, 0, 181, 3_015));

    assert_eq!(protected.remedy, TAG as u8);
    assert_eq!(protected.caller, KEEPER);
    assert_eq!(protected.amount.get(), 0);
    assert_eq!(protected.queued, 0);
    assert_eq!(trading_dollars(&protected.before), [1_000, 200]);
    assert_eq!(trading_dollars(&protected.after), [989, 110]);
    // The reduction does not touch the lending venue: after is what the decision read.
    assert_eq!(protected.after.lending, protected.before.lending);

    // The account counts the events, and nothing else of it changes.
    let mut expected = read(&accounts[1]);
    expected.event_count = 4.into();
    assert_eq!(read(&outcome.accounts[1]), expected);
}

#[test]
fn a_hedge_reduction_frees_margin_for_the_lending_venue() {
    let accounts = accounts_with(&Venues::at(TAG, ABOVE_TRIGGER));
    let views = autopilot::reduction_views(&HEDGED_IN_BAND, &HEDGE_REDUCED);
    let outcome = reduce(&accounts, &views);
    assert_eq!(outcome.result, Ok(()));
    assert_eq!(outcome.unread_return_data, 0);
    let protected: Protected = event(&outcome.events[2]);
    // 73.24% of the hedge: what frees the $1,700 that repay lending to its target of 60%.
    assert_eq!(protected.fraction_bps.get(), 7_324);
    let sol: OrderSent = event(&outcome.events[0]);
    let eth: OrderSent = event(&outcome.events[1]);
    assert_eq!(order(&sol), (MARKETS[0].asset_id, 1, 733, 15_920));
    assert_eq!(order(&eth), (MARKETS[2].asset_id, 0, 293, 3_015));
}

/// Threat: T-22.
#[test]
fn a_reduction_runs_only_on_the_rules_reduction() {
    let refused = |venues: &Venues, trader: &Trader, error: BallastError| {
        let accounts = accounts_with(venues);
        let outcome = reduce(&accounts, &trader.views());
        assert_refused(&outcome, &accounts, error);
    };
    // Within its band, 750%, with lending healthy: nothing to do.
    let in_band = Trader {
        equity: 1_500,
        ..HEDGED
    };
    refused(&Venues::healthy(TAG), &in_band, BallastError::NotTriggered);
    // Below its minimum with room to borrow: a top-up.
    refused(&Venues::healthy(TAG), &HEDGED, BallastError::OtherRemedy);
    // Lending above its trigger, the trader with $700 free: a repayment.
    let free = Trader {
        equity: 2_500,
        ..HEDGED
    };
    refused(
        &Venues::at(TAG, ABOVE_TRIGGER),
        &free,
        BallastError::OtherRemedy,
    );
    // Lending above its trigger, the settings deleveraging lending first: lending's reduction.
    let lending_first = Settings {
        deleverage_order: DeleverageOrder::LendingFirst,
        ..settings()
    };
    let venues = Venues {
        state: opened_with(|state| state.settings = (&lending_first).into()),
        ..Venues::at(TAG, ABOVE_TRIGGER)
    };
    refused(&venues, &HEDGED_IN_BAND, BallastError::OtherRemedy);
    // Below its minimum without a position: nothing a reduction can close.
    let flat = Trader {
        positions: [(0, 0); 3],
        ..HEDGED
    };
    refused(&Venues::at(TAG, AT_CAP), &flat, BallastError::OtherRemedy);
}

/// Threat: T-23, T-25.
#[test]
fn a_reduction_takes_no_arguments_and_runs_only_while_the_autopilot_protects() {
    let accounts = accounts_with(&Venues::at(TAG, AT_CAP));
    let env = TestEnv::at(NOW);
    let entries: Vec<Entry> = accounts.iter().cloned().map(Entry::from).collect();
    let outcome = run(&entries, &[TAG as u8, 0], &env);
    assert_refused(&outcome, &accounts, BallastError::InvalidInstructionData);

    for mode in [Mode::Off, Mode::WarnOnly] {
        let off = Settings { mode, ..settings() };
        let venues = Venues {
            state: opened_with(|state| state.settings = (&off).into()),
            ..Venues::at(TAG, AT_CAP)
        };
        let accounts = accounts_with(&venues);
        let outcome = reduce(&accounts, &HEDGED.views());
        assert_refused(&outcome, &accounts, BallastError::AutopilotOff);
    }
}

/// Threat: T-42.
#[test]
fn a_hedge_reduction_waits_for_a_pending_withdrawal() {
    let views = autopilot::reduction_views(&HEDGED_IN_BAND, &HEDGE_REDUCED);
    // The autopilot's own withdrawal, recorded.
    let recorded = Venues {
        state: opened_with(|state| {
            state.withdrawal =
                PendingWithdrawal::asked(100_000_000, TestEnv::SLOT, Tag::RepayLending as u8);
        }),
        ..Venues::at(TAG, ABOVE_TRIGGER)
    };
    // A request of the trader's in Phoenix's queue, whoever asked.
    let queued = Venues {
        queue: autopilot::withdraw_queue(&[our_request(100_000_000)]),
        ..Venues::at(TAG, ABOVE_TRIGGER)
    };
    // Above its minimum the reduction only frees margin for lending, which cannot leave the
    // trading venue before the pending request is paid.
    for venues in [&recorded, &queued] {
        let accounts = accounts_with(venues);
        let outcome = reduce(&accounts, &views);
        assert_refused(&outcome, &accounts, BallastError::WithdrawalPending);
    }
}

/// Threat: T-42.
#[test]
fn a_reduction_below_the_minimum_runs_whatever_is_pending() {
    let views = autopilot::reduction_views(&HEDGED, &REDUCED);
    let recorded = Venues {
        state: opened_with(|state| {
            state.withdrawal =
                PendingWithdrawal::asked(100_000_000, TestEnv::SLOT, Tag::RepayLending as u8);
        }),
        ..Venues::at(TAG, AT_CAP)
    };
    let queued = Venues {
        queue: autopilot::withdraw_queue(&[our_request(100_000_000)]),
        ..Venues::at(TAG, AT_CAP)
    };
    for venues in [&recorded, &queued] {
        let outcome = reduce(&accounts_with(venues), &views);
        assert_eq!(outcome.result, Ok(()));
        assert_eq!(outcome.unread_return_data, 0);
    }
}

/// The oldest slot an oracle's price may have been written in and count for a reduction in
/// [`TestEnv::SLOT`].
const OLDEST: u64 = TestEnv::SLOT - INDEX_PRICE_MAX_AGE_SLOTS;

/// The reduction's accounts with the lending venue [`AT_CAP`], SOL's oracle prices in
/// Phoenix's map `sol`, the other markets' fresh.
fn with_sol_oracles(sol: Oracles) -> Vec<Account> {
    let mut oracles = autopilot::oracles_in(TestEnv::SLOT);
    oracles[0] = sol;
    accounts_with(&Venues {
        asset_map: autopilot::asset_map(&oracles),
        ..Venues::at(TAG, AT_CAP)
    })
}

/// Threat: T-27, T-37, T-38.
#[test]
fn every_limit_comes_from_a_fresh_index_price() {
    let views = autopilot::reduction_views(&HEDGED, &REDUCED);
    let index = INDEX_PRICES[0];
    let limit = |accounts: &[Account]| {
        let outcome = reduce(accounts, &views);
        assert_eq!(outcome.result, Ok(()));
        let sol: OrderSent = event(&outcome.events[0]);
        sol.price_limit.get()
    };
    // Written as long ago as a price may be and count: the limit is the index's, less 0.5%.
    let sol = phoenix_fixtures::oracles(index, OLDEST);
    assert_eq!(limit(&with_sol_oracles(sol)), 15_920);

    // The median of the prices that count: two far off on either side move nothing, nor do
    // a stale one, a divergent one and one never written, whatever they hold.
    let mut outliers = sol;
    outliers.prices[0].ticks = 1;
    outliers.prices[2].ticks = 1_000_000;
    assert_eq!(limit(&with_sol_oracles(outliers)), 15_920);
    let mut ignored = outliers;
    ignored.prices[0].slot = OLDEST - 1;
    ignored.prices[2].divergent = true;
    ignored.prices[3] = OraclePrice::default();
    assert_eq!(limit(&with_sol_oracles(ignored)), 15_920);

    // A slot older; Phoenix's threshold a slot shorter; no price written; every oracle
    // divergent; fewer prices that count than Phoenix's quorum: no order is sent, ETH's
    // included.
    let stale = phoenix_fixtures::oracles(index, OLDEST - 1);
    let shorter = Oracles {
        stale_threshold: INDEX_PRICE_MAX_AGE_SLOTS - 1,
        ..sol
    };
    let unwritten = phoenix_fixtures::oracles(0, TestEnv::SLOT);
    let mut divergent = sol;
    for price in &mut divergent.prices {
        price.divergent = true;
    }
    let mut below_quorum = Oracles { quorum: 5, ..sol };
    below_quorum.prices[3].slot = OLDEST - 1;
    for oracles in [stale, shorter, unwritten, divergent, below_quorum] {
        let accounts = with_sol_oracles(oracles);
        let outcome = reduce(&accounts, &views);
        assert_refused(&outcome, &accounts, PhoenixError::IndexPriceUnavailable);
    }

    // SOL missing from the map, as when Phoenix delists it.
    let others: Vec<_> = MARKETS
        .iter()
        .zip(autopilot::oracles_in(TestEnv::SLOT))
        .skip(1)
        .collect();
    let accounts = accounts_with(&Venues {
        asset_map: phoenix_fixtures::asset_map(&others),
        ..Venues::at(TAG, AT_CAP)
    });
    let outcome = reduce(&accounts, &views);
    assert_refused(&outcome, &accounts, PhoenixError::IndexPriceUnavailable);
}

/// The index prices come from Phoenix's own map alone: the account at its address must be
/// Eternal's and read as the map.
///
/// Threat: T-27, T-38.
#[test]
fn the_index_prices_come_from_phoenixs_map_alone() {
    let accounts = accounts_with(&Venues::at(TAG, AT_CAP));
    let views = autopilot::reduction_views(&HEDGED, &REDUCED);
    let map = place("perp_asset_map");
    let mut another_owner = accounts.clone();
    another_owner[map].owner = [0x77; 32];
    let mut shorter = accounts.clone();
    shorter[map].data.truncate(ASSET_MAP_LEN - 1);
    let mut another_discriminant = accounts.clone();
    another_discriminant[map].data[0] ^= 1;
    for accounts in [another_owner, shorter, another_discriminant] {
        let outcome = reduce(&accounts, &views);
        assert_refused(&outcome, &accounts, PhoenixError::WrongExchangeAccount);
    }
}

/// Threat: T-19.
#[test]
fn no_position_may_grow() {
    let accounts = accounts_with(&Venues::at(TAG, AT_CAP));
    let after = |positions: [(i64, i64); 3]| Trader {
        positions,
        ..REDUCED
    };
    let grown = [
        // SOL's long larger than before.
        after([(1_001, 3_003), (0, 0), (-219, -1_095)]),
        // SOL's long sold past nothing, into a short.
        after([(-10, -30), (0, 0), (-219, -1_095)]),
        // A position in BTC, where there was none.
        after([(549, 1_647), (5, 50), (-219, -1_095)]),
        // ETH's short bought back past nothing, into a long.
        after([(549, 1_647), (0, 0), (1, 5)]),
    ];
    for trader in grown {
        let outcome = reduce(&accounts, &autopilot::reduction_views(&HEDGED, &trader));
        assert_refused(&outcome, &accounts, BallastError::PositionGrew);
    }
    // Closed whole: nothing grew.
    let closed = Trader {
        equity: 975,
        maintenance: 0,
        positions: [(0, 0); 3],
    };
    let outcome = reduce(&accounts, &autopilot::reduction_views(&HEDGED, &closed));
    assert_eq!(outcome.result, Ok(()));
}

/// Threat: T-14.
#[test]
fn the_trading_venue_must_be_healthier_after() {
    let accounts = accounts_with(&Venues::at(TAG, AT_CAP));
    // Nothing filled.
    let outcome = reduce(&accounts, &autopilot::reduction_views(&HEDGED, &HEDGED));
    assert_refused(&outcome, &accounts, BallastError::NotHealthier);
    // Smaller positions, but equity lost faster than the requirement fell: 400%.
    let worse = Trader {
        equity: 440,
        ..REDUCED
    };
    let outcome = reduce(&accounts, &autopilot::reduction_views(&HEDGED, &worse));
    assert_refused(&outcome, &accounts, BallastError::NotHealthier);
}

/// Threat: T-03, T-15.
#[test]
fn a_reduction_takes_every_pinned_market_at_its_place() {
    let accounts = accounts_with(&Venues::at(TAG, AT_CAP));
    let views = autopilot::reduction_views(&HEDGED, &REDUCED);
    // BTC's order book in SOL's place.
    let mut swapped = accounts.clone();
    swapped[place("orderbook_0")] = accounts[place("orderbook_1")].clone();
    let outcome = reduce(&swapped, &views);
    assert_refused(&outcome, &swapped, PhoenixError::UnknownMarket);
    // This program's address in BTC's place: a caller cannot leave a market out, even one
    // without a position.
    let mut left_out = accounts.clone();
    for name in ["orderbook_1", "splines_1"] {
        left_out[place(name)] = program();
    }
    let outcome = reduce(&left_out, &views);
    assert_refused(&outcome, &left_out, PhoenixError::UnknownMarket);
}

/// Threat: T-15.
#[test]
fn where_no_market_is_pinned_the_reduction_takes_this_programs_address() {
    let venues = Venues {
        state: autopilot::opened_on(2),
        ..Venues::at(TAG, AT_CAP)
    };
    let mut accounts = accounts_with(&venues);
    // This program's address in ETH's places, as the runtime passes it: read-only.
    for name in ["orderbook_2", "splines_2"] {
        assert_eq!(accounts[place(name)], program());
    }
    let before = Trader {
        positions: [(1_000, 5_000), (0, 0), (0, 0)],
        ..HEDGED
    };
    let after = Trader {
        positions: [(549, 2_745), (0, 0), (0, 0)],
        ..REDUCED
    };
    let views = autopilot::two_market_reduction_views(&before, &after);
    let outcome = reduce(&accounts, &views);
    assert_eq!(outcome.result, Ok(()));
    assert_eq!(outcome.unread_return_data, 0);
    assert_eq!(outcome.events.len(), 2);
    let sol: OrderSent = event(&outcome.events[0]);
    assert_eq!(order(&sol), (MARKETS[0].asset_id, 1, 451, 15_920));

    // ETH's books where no market is pinned: refused.
    accounts[place("orderbook_2")] = MARKETS[2].orderbook_account().writable();
    accounts[place("splines_2")] = MARKETS[2].splines_account().writable();
    let outcome = reduce(&accounts, &views);
    assert_refused(&outcome, &accounts, PhoenixError::UnknownMarket);
}

/// The reduction runs at the top level, among only what a keeper needs: a caller cannot trade
/// on Phoenix's book, or borrow the reserve away, around it in the same transaction.
///
/// Threat: T-27, T-29, T-30, T-31, T-33.
#[test]
fn a_reduction_runs_at_the_top_level_among_what_a_keeper_needs() {
    let own = (ballast_program::ID, vec![TAG as u8]);
    let in_transaction = |instructions: &[(Pubkey, Vec<u8>)], current: u16| {
        accounts_with(&Venues {
            sysvar: autopilot::instructions_sysvar(instructions, current),
            ..Venues::at(TAG, AT_CAP)
        })
    };
    let views = autopilot::reduction_views(&HEDGED, &REDUCED);

    // After a compute budget and klend's refresh of the obligation, as a keeper sends it.
    let compute_budget = (guard::COMPUTE_BUDGET_ID, vec![2, 0, 0, 0, 0]);
    let refresh = (KLEND_PROGRAM_ID, klend::REFRESH_OBLIGATION.to_vec());
    let accounts = in_transaction(&[compute_budget, refresh, own.clone()], 2);
    let outcome = reduce(&accounts, &views);
    assert_eq!(outcome.result, Ok(()));

    // An order on Phoenix's book before and after it, as a sandwich would place them; a flash
    // loan that empties the reserve, so the rule cannot top up and reduces instead.
    let order = (
        ETERNAL,
        PhoenixInstruction::PlaceLimitOrder.discriminant().to_vec(),
    );
    let flash_loan = (
        KLEND_PROGRAM_ID,
        klend::FLASH_BORROW_RESERVE_LIQUIDITY.to_vec(),
    );
    for around in [
        vec![order.clone(), own.clone(), order],
        vec![flash_loan, own.clone()],
    ] {
        let current = around.iter().position(|ix| *ix == own).unwrap();
        let accounts = in_transaction(&around, u16::try_from(current).unwrap());
        let outcome = reduce(&accounts, &views);
        assert_refused(&outcome, &accounts, BallastError::ForeignInstruction);
    }

    // Called by another program: the instruction at the top level is not the reduction.
    let caller = ([0x77; 32], vec![TAG as u8]);
    let accounts = in_transaction(&[caller, own], 0);
    let outcome = reduce(&accounts, &views);
    assert_refused(&outcome, &accounts, BallastError::CalledByProgram);
}

/// Threat: T-86, T-29.
#[test]
fn a_reduction_refuses_lighthouses_assertions() {
    let own = (ballast_program::ID, vec![TAG as u8]);
    let in_transaction = |instructions: &[(Pubkey, Vec<u8>)], current: u16| {
        accounts_with(&Venues {
            sysvar: autopilot::instructions_sysvar(instructions, current),
            ..Venues::at(TAG, AT_CAP)
        })
    };
    let views = autopilot::reduction_views(&HEDGED, &REDUCED);
    // A clock assertion, as wallets add them, before the reduction or after it; and beside a
    // `finish_withdrawal`, which Lighthouse may run beside.
    let clock = (
        guard::LIGHTHOUSE_ID,
        vec![15, 1, 4, 128, 202, 17, 107, 0, 0, 0, 0, 3],
    );
    let finish = (ballast_program::ID, vec![Tag::FinishWithdrawal as u8]);
    for (instructions, current) in [
        (vec![clock.clone(), own.clone()], 1),
        (vec![own.clone(), clock.clone()], 0),
        (vec![clock, finish, own], 2),
    ] {
        let accounts = in_transaction(&instructions, current);
        let outcome = reduce(&accounts, &views);
        assert_refused(&outcome, &accounts, BallastError::ForeignInstruction);
    }
}
