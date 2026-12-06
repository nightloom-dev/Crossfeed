//! `vectors/decisions.json`: the autopilot's decision as the program reads it (ADR 0009), for
//! clients that repeat it before a remedy is sent: the SDK, the web, a keeper.
//!
//! Each vector is what [`Autopilot::begin`] reads and returns on the host. In: the data of
//! both venues as klend's refresh and Hawkeye's views leave it, the settings in force and the
//! moment. Out: both venues' health for the decision, the account's positions and queued
//! withdrawals, and the rule's action; or the error the program returns. Off-chain neither
//! call does anything, so the data is the case's own, and the vector is the program's own
//! reading of it: a client that matches every vector reads as the program reads.
//!
//! Each case's name says what it shows, with its numbers; the case checks them.

use ballast_math::{Action, Portfolio, Usd};
use ballast_program::error::BallastError;
use ballast_program::events::DecisionHealth;
use ballast_program::instruction::Tag;
use ballast_program::instructions::autopilot::{Autopilot, Layout};
use ballast_program::instructions::top_up_trading;
use ballast_program::venues::kamino::{KaminoError, PriceChecks};
use ballast_program::venues::phoenix::{PhoenixConfig, PhoenixError, PhoenixMarket};
use ballast_program::venues::trading::{Positions, QueuedWithdrawals};
use klend_interface::state::PodU128;
use phoenix_rise_ix::hawkeye::ViewAssetReturn;
use pinocchio::program_error::ProgramError;
use serde_json::{Value, json};

use crate::common::autopilot::{
    self, ABOVE_MAX, ABOVE_TRIGGER, AT_CAP, FREE, HEDGED, HEDGED_IN_BAND, QUEUED, Request, Trader,
    Venues, our_request,
};
use crate::common::fixtures::ACCOUNT;
use crate::common::kamino::{self, DOLLAR, HEALTHY, OBLIGATION, Values};
use crate::common::phoenix::{self, TRADER};
use crate::common::{Account, Entry, TestEnv, with_accounts};
use crate::{errors, events, json};

/// The moment of every case, as the other vectors have it.
const NOW: i64 = 1_765_000_000;

/// The remedy whose accounts every case is read with. Every remedy reads the same decision.
const TAG: Tag = Tag::TopUpTrading;

/// A dollar in base units of USDC.
const USDC: i64 = 1_000_000;

/// `vectors/decisions.json`.
pub(crate) fn vectors() -> String {
    let about = json::about(
        "Golden vectors for clients that repeat the autopilot's decision (ADR 0009; \
         docs/reference/venues.md, \"A decision's read\")",
    );
    let vectors: Vec<Value> = cases().iter().map(Case::vector).collect();
    json::file(
        &about,
        &[
            ("account", Value::from(json::key(&ACCOUNT))),
            ("trader", Value::from(json::key(&TRADER))),
        ],
        &[("cases", vectors)],
    )
}

/// What [`Autopilot::begin`] read and decided.
struct Read {
    before: Portfolio,
    positions: Positions,
    queued: QueuedWithdrawals,
    action: Action,
}

/// A case: what the venues hold, what Hawkeye's views return, and what the case's name says
/// the program reads from them, or the error it returns.
struct Case {
    name: &'static str,
    venues: Venues,
    views: Vec<Vec<u8>>,
    expect: Result<fn(&Read), ProgramError>,
}

impl Case {
    /// Reads the case as [`Autopilot::begin`] does, checks it against what its name says, and
    /// writes its vector.
    fn vector(&self) -> Value {
        let read = read(&self.venues, &self.views);
        let outcome = match (&read, &self.expect) {
            (Ok(read), Ok(check)) => {
                check(read);
                json!({
                    "health": events::decision_health_json(&DecisionHealth::new(
                        &read.before.lending,
                        &read.before.trading,
                    )),
                    "positions": read.positions.0.map(|lots| lots.to_string()),
                    "queued": {
                        "requests": read.queued.requests,
                        "amount": read.queued.amount.to_string(),
                    },
                    "action": action_json(read.action),
                })
            }
            (Err(error), Err(expected)) => {
                assert_eq!(error, expected, "{}", self.name);
                let ProgramError::Custom(code) = *error else {
                    panic!("{}: not one of the program's errors: {error:?}", self.name);
                };
                json!({ "error": errors::name(code) })
            }
            (Ok(_), Err(expected)) => panic!("{}: read, though {expected:?} expected", self.name),
            (Err(error), Ok(_)) => panic!("{}: {error:?}", self.name),
        };
        let state = &self.venues.state;
        let markets: Vec<u32> = state
            .venue::<PhoenixConfig>()
            .unwrap()
            .markets()
            .map(PhoenixMarket::asset_id)
            .collect();
        let obligation = &self.venues.obligation;
        let mut vector = json!({
            "case": self.name,
            "now": {
                "slot": TestEnv::SLOT.to_string(),
                "unixTimestamp": NOW.to_string(),
            },
            "settings": json::settings(&state.settings),
            "markets": markets,
            "obligation": if obligation.data.is_empty() || obligation.lamports == 0 {
                Value::Null
            } else {
                data_json(&obligation.data)
            },
            "lendingMarket": data_json(&self.venues.market.data),
            "debtReserve": data_json(&self.venues.debt_reserve.data),
            "queue": data_json(&self.venues.queue.data),
            "views": self.views.iter().map(|view| json::hex(view)).collect::<Vec<_>>(),
        });
        let (Value::Object(fields), Value::Object(outcome)) = (&mut vector, outcome) else {
            unreachable!("both are objects");
        };
        fields.extend(outcome);
        vector
    }
}

/// Reads `venues`, with `views` as Hawkeye's return data, as [`Autopilot::begin`] reads them
/// for a remedy.
fn read(venues: &Venues, views: &[Vec<u8>]) -> Result<Read, ProgramError> {
    let entries: Vec<Entry> = autopilot::accounts(TAG, venues)
        .into_iter()
        .map(Entry::from)
        .collect();
    let env = TestEnv::at(NOW);
    phoenix::will_view(&env, views);
    let read = with_accounts(&entries, |accounts| {
        Autopilot::begin(TAG, accounts, &Layout::of(&top_up_trading::ACCOUNTS), &env).map(
            |autopilot| Read {
                before: autopilot.before,
                positions: autopilot.positions,
                queued: autopilot.queued,
                action: autopilot.action,
            },
        )
    });
    if read.is_ok() {
        assert_eq!(env.unread_return_data(), 0, "the decision reads every view");
    }
    read
}

/// Account data as the vectors give it: its length, and its runs of 8-byte words that are not
/// all zero, each at its offset, in hex.
fn data_json(data: &[u8]) -> Value {
    let mut runs = Vec::new();
    let mut start = None;
    for (at, word) in data.chunks(8).enumerate() {
        let offset = at * 8;
        match (start, word.iter().all(|byte| *byte == 0)) {
            (None, false) => start = Some(offset),
            (Some(from), true) => {
                runs.push(json!([from, json::hex(&data[from..offset])]));
                start = None;
            }
            _ => {}
        }
    }
    if let Some(from) = start {
        runs.push(json!([from, json::hex(&data[from..])]));
    }
    json!({ "length": data.len(), "runs": runs })
}

/// The rule's action as `@ballast/math`'s vectors give it.
fn action_json(action: Action) -> Value {
    let amount = |usd: Usd| usd.micros().to_string();
    match action {
        Action::None => json!({ "kind": "none" }),
        Action::TopUpTrading { amount: usd } => {
            json!({ "kind": "topUpTrading", "amount": amount(usd) })
        }
        Action::RepayLending { amount: usd } => {
            json!({ "kind": "repayLending", "amount": amount(usd) })
        }
        Action::ReturnExcess { amount: usd } => {
            json!({ "kind": "returnExcess", "amount": amount(usd) })
        }
        Action::ReduceTrading { fraction } => {
            json!({ "kind": "reduceTrading", "fraction": fraction.get() })
        }
        Action::ReduceLending { collateral } => {
            json!({ "kind": "reduceLending", "collateral": amount(collateral) })
        }
        Action::NoRemedy => json!({ "kind": "noRemedy" }),
    }
}

fn cases() -> Vec<Case> {
    [
        lending_cases(),
        room_cases(),
        flag_cases(),
        unread_lending_cases(),
        trading_cases(),
        action_cases(),
        fee_cases(),
        reserve_cases(),
        obligation_cases(),
        queue_cases(),
        view_cases(),
    ]
    .into_iter()
    .flatten()
    .collect()
}

/// Both venues open on the fixtures' settings, the obligation at `values`, nothing queued.
fn at(values: Values) -> Venues {
    Venues::at(TAG, values)
}

/// [`at`] a healthy obligation, the debt reserve `edit`ed.
fn with_reserve(edit: impl FnOnce(&mut klend_interface::state::Reserve)) -> Venues {
    Venues {
        debt_reserve: autopilot::debt_reserve_with(edit),
        ..at(HEALTHY)
    }
}

/// [`at`] a healthy obligation `edit`ed.
fn with_obligation(edit: impl FnOnce(&mut klend_interface::state::Obligation)) -> Venues {
    Venues {
        obligation: kamino::obligation_at(HEALTHY, edit),
        ..at(HEALTHY)
    }
}

/// A trader within its band, at 700%: $1,400 of equity against $200 of maintenance margin,
/// long $5,000 of SOL.
fn in_band() -> Vec<Vec<u8>> {
    autopilot::views(1_400, 200)
}

/// A case of a trader [`in_band`] with `venues`, whose name `expect` checks.
fn allowed(name: &'static str, venues: Venues, expect: fn(&Read)) -> Case {
    Case {
        name,
        venues,
        views: in_band(),
        expect: Ok(expect),
    }
}

fn dollars(amount: i64) -> i64 {
    amount * USDC
}

/// The lending venue's health in a read: collateral, debt, allowed and liquidation debt.
fn lending(read: &Read) -> [i64; 4] {
    let lending = &read.before.lending;
    [
        lending.collateral(),
        lending.debt(),
        lending.allowed_debt(),
        lending.liquidation_debt(),
    ]
    .map(Usd::micros)
}

/// Cases of the lending venue's health: its unit and its rounding.
fn lending_cases() -> Vec<Case> {
    vec![
        allowed(
            "an obligation 50% of the way to liquidation, USDC at a dollar with no borrow factor \
             or fee, the reserve far from its limits: $10,000 of collateral, $4,000 of debt, \
             $8,000 at liquidation, and the allowed debt the debt plus the band's room to its \
             borrow cap of 50% less the unit the read after a borrow may round up: \
             $4,999.999999",
            at(HEALTHY),
            |read| {
                let [collateral, debt, allowed, liquidation] = lending(read);
                assert_eq!(
                    [collateral, debt, liquidation],
                    [10_000, 4_000, 8_000].map(dollars)
                );
                assert_eq!(allowed, dollars(5_000) - 1);
                assert_eq!(read.action, Action::None);
            },
        ),
        allowed(
            "USDC at $0.9998 with a borrow factor of 125%: every value in base units of USDC \
             at 1.24975 dollars a unit's weight, collateral and both limits rounded down, the \
             debt up",
            with_reserve(|reserve| {
                reserve.liquidity.market_price_sf =
                    PodU128::from_primitive(DOLLAR * 9_998 / 10_000);
                reserve.config.borrow_factor_pct = 125;
            }),
            |read| {
                let [collateral, debt, _, liquidation] = lending(read);
                // 10,000 / 1.24975 = 8,001.600320..., 4,000 / 1.24975 = 3,200.640128...
                assert_eq!(collateral, 8_001_600_320);
                assert_eq!(debt, 3_200_640_129);
                assert_eq!(liquidation, 6_401_280_256);
            },
        ),
        allowed(
            "the obligation in an elevation group: the debt weighs at the price alone, the \
             reserve's borrow factor of 125% and its limit outside elevation groups, here none \
             left, not read",
            Venues {
                obligation: kamino::obligation_at(HEALTHY, |obligation| {
                    obligation.elevation_group = 1;
                }),
                ..with_reserve(|reserve| {
                    reserve.config.borrow_factor_pct = 125;
                    reserve.config.borrow_limit_outside_elevation_group = 0;
                })
            },
            |read| {
                assert_eq!(
                    lending(read),
                    [
                        dollars(10_000),
                        dollars(4_000),
                        dollars(5_000) - 1,
                        dollars(8_000)
                    ]
                );
            },
        ),
    ]
}

/// Cases of the room to borrow the reserve leaves: each of its limits, and the fee.
fn room_cases() -> Vec<Case> {
    let lent = dollars(1_000_000).unsigned_abs();
    vec![
        allowed(
            "the reserve's borrow limit $250 above what it has lent, which has a fraction of a \
             unit: what is lent rounds up, so $249.999999 more",
            with_reserve(|reserve| {
                reserve.liquidity.borrowed_amount_sf =
                    PodU128::from_primitive(u128::from(lent) * DOLLAR + 1);
                reserve.config.borrow_limit = lent + dollars(250).unsigned_abs();
            }),
            |read| assert_eq!(lending(read)[2], dollars(4_250) - 1),
        ),
        allowed(
            "$600 in the reserve's vault, $100 of collateral tokens queued for withdrawal at an \
             exchange rate of 1.25, so $125 of it claimed: $475 more",
            with_reserve(|reserve| {
                reserve.liquidity.total_available_amount = dollars(600).unsigned_abs();
                reserve.liquidity.borrowed_amount_sf =
                    PodU128::from_primitive(u128::from(dollars(650).unsigned_abs()) * DOLLAR);
                reserve.collateral.mint_total_supply = dollars(1_000).unsigned_abs();
                reserve.withdraw_queue.queued_collateral_amount = dollars(100).unsigned_abs();
            }),
            |read| assert_eq!(lending(read)[2], dollars(4_475)),
        ),
        allowed(
            "a reserve that lends until 80% of its liquidity is lent, with $2,000 of $3,000 \
             lent: a unit less than $400 more",
            with_reserve(|reserve| {
                reserve.liquidity.total_available_amount = dollars(1_000).unsigned_abs();
                reserve.liquidity.borrowed_amount_sf =
                    PodU128::from_primitive(u128::from(dollars(2_000).unsigned_abs()) * DOLLAR);
                reserve.config.utilization_limit_block_borrowing_above_pct = 80;
            }),
            |read| assert_eq!(lending(read)[2], dollars(4_400) - 1),
        ),
        allowed(
            "outside elevation groups, the reserve's limit there $300 above what it has lent \
             there: $300 more",
            with_reserve(|reserve| {
                reserve.config.borrow_limit_outside_elevation_group = lent;
                reserve.borrowed_amount_outside_elevation_group =
                    lent - dollars(300).unsigned_abs();
            }),
            |read| assert_eq!(lending(read)[2], dollars(4_300)),
        ),
        allowed(
            "a debt withdrawal cap of $600 a day, $450 of it borrowed in the hour the interval \
             has run: $150 more",
            with_reserve(|reserve| cap(reserve, NOW - 3_600)),
            |read| assert_eq!(lending(read)[2], dollars(4_150)),
        ),
        allowed(
            "the same cap a day after its interval started: the interval starts afresh, $600 \
             more",
            with_reserve(|reserve| cap(reserve, NOW - 86_400)),
            |read| assert_eq!(lending(read)[2], dollars(4_600)),
        ),
        allowed(
            "an origination fee of 0.5%: of the band's $1,000 of room less a unit, a borrow \
             receives what its debt with the fee keeps within it, $995.024875",
            with_reserve(|reserve| {
                reserve.config.fees.origination_fee_sf = u64::try_from(DOLLAR / 200).unwrap();
            }),
            |read| assert_eq!(lending(read)[2], dollars(4_000) + 995_024_875),
        ),
        Case {
            name: "prices that pass the checks liquidation needs, not the TWAP's: the health \
                   counts, but klend would not lend, so no room, and a trader at 500% with \
                   positions is reduced rather than topped up",
            venues: with_obligation(|obligation| {
                obligation.last_update.price_status = PriceChecks::LIQUIDATION.bits();
            }),
            views: HEDGED.views(),
            expect: Ok(|read| {
                assert_eq!(lending(read)[2], dollars(4_000));
                assert!(matches!(read.action, Action::ReduceTrading { .. }));
            }),
        },
    ]
}

/// Cases where klend would not lend for a flag of the market, the reserve or the obligation:
/// no room, and a trader at 500% with positions is reduced rather than topped up.
fn flag_cases() -> Vec<Case> {
    let no_room = |name, venues| Case {
        name,
        venues,
        views: HEDGED.views(),
        expect: Ok(|read| {
            assert_eq!(lending(read)[2], dollars(4_000));
            assert!(matches!(read.action, Action::ReduceTrading { .. }));
        }),
    };
    vec![
        no_room(
            "the market's owner disabled borrowing: no room",
            Venues {
                market: kamino::market_with(|market| market.borrow_disabled = 1),
                ..at(HEALTHY)
            },
        ),
        no_room(
            "the debt reserve is obsolete: no room",
            with_reserve(|reserve| reserve.config.status = 1),
        ),
        no_room(
            "the debt reserve is in emergency mode: no room",
            with_reserve(|reserve| reserve.config.emergency_mode = 1),
        ),
        no_room(
            "the debt reserve's debt matured at this second: no room",
            with_reserve(|reserve| reserve.config.debt_maturity_timestamp = NOW.unsigned_abs()),
        ),
        no_room(
            "klend disabled borrowing for the obligation outside elevation groups: no room",
            with_obligation(|obligation| obligation.borrowing_disabled = 1),
        ),
        no_room(
            "the obligation is marked for deleveraging: no room",
            with_obligation(|obligation| {
                obligation.autodeleverage_margin_call_started_timestamp = 1;
            }),
        ),
        no_room(
            "the obligation has a deposit in an obsolete reserve: no room",
            with_obligation(|obligation| obligation.num_of_obsolete_deposit_reserves = 1),
        ),
        no_room(
            "the obligation has a borrow in an obsolete reserve: no room",
            with_obligation(|obligation| obligation.num_of_obsolete_borrow_reserves = 1),
        ),
    ]
}

/// A debt withdrawal cap of $600 a day, $450 taken in the interval that started at `start`.
fn cap(reserve: &mut klend_interface::state::Reserve, start: i64) {
    let cap = &mut reserve.config.debt_withdrawal_cap;
    cap.config_capacity = dollars(600);
    cap.current_total = dollars(450);
    cap.last_interval_start_timestamp = start.unsigned_abs();
    cap.config_interval_length_seconds = 86_400;
}

/// Cases where the lending venue reads as no position, and where it cannot be read.
fn unread_lending_cases() -> Vec<Case> {
    let no_position = |read: &Read| {
        assert_eq!(lending(read), [0; 4]);
        assert_eq!(read.action, Action::None);
    };
    let refused = |name, venues, error: ProgramError| Case {
        name,
        venues,
        views: in_band(),
        expect: Err(error),
    };
    vec![
        allowed(
            "klend closed the obligation: no position, all zero",
            Venues {
                obligation: Account::nothing(OBLIGATION).writable(),
                ..at(HEALTHY)
            },
            no_position,
        ),
        allowed(
            "prices older than klend allows a liquidation: liquidators cannot act on them, so \
             the lending venue reads as no position",
            with_obligation(|obligation| {
                obligation.last_update.price_status =
                    PriceChecks::ALL.bits() & !PriceChecks::AGE.bits();
            }),
            no_position,
        ),
        allowed(
            "a price of zero: nothing weighs against it, so no position",
            with_reserve(|reserve| {
                reserve.liquidity.market_price_sf = PodU128::from_primitive(0);
            }),
            no_position,
        ),
        refused(
            "the obligation refreshed in an earlier slot, which the program refuses",
            with_obligation(|obligation| obligation.last_update.slot = TestEnv::SLOT - 1),
            KaminoError::ObligationStale.into(),
        ),
        refused(
            "the obligation marked stale after its refresh, which the program refuses",
            with_obligation(|obligation| obligation.last_update.stale = 1),
            KaminoError::ObligationStale.into(),
        ),
        refused(
            "the debt reserve refreshed in an earlier slot, which the program refuses",
            with_reserve(|reserve| reserve.last_update.slot = TestEnv::SLOT - 1),
            KaminoError::ObligationStale.into(),
        ),
        refused(
            "USDC at $256: a unit's weight beyond what the program computes in, which it \
             refuses",
            with_reserve(|reserve| {
                reserve.liquidity.market_price_sf = PodU128::from_primitive(256 * DOLLAR);
            }),
            BallastError::MathOverflow.into(),
        ),
    ]
}

/// Cases of the trading venue: the queue, and the positions.
fn trading_cases() -> Vec<Case> {
    let queued = |requests: &[Request]| Venues {
        queue: autopilot::withdraw_queue(requests),
        ..at(HEALTHY)
    };
    let other = Request {
        trader: [0x77; 32],
        amount: dollars(1_000).unsigned_abs(),
        state: QUEUED,
    };
    vec![
        allowed(
            "the trader's request of $300 in Phoenix's withdraw queue, behind another \
             trader's: it and the enqueueing fee of $0.50 count as paid, so $1,099.50 of \
             equity, 549.75%, and the rule tops up $700.50 to the target of 900%",
            queued(&[other, our_request(dollars(300).unsigned_abs())]),
            |read| {
                assert_eq!(read.queued.requests, 1);
                assert_eq!(read.before.trading.equity().micros(), 1_099_500_000);
                assert_eq!(
                    read.action,
                    Action::TopUpTrading {
                        amount: Usd::from_micros(700_500_000)
                    }
                );
            },
        ),
        allowed(
            "another trader's request alone in the queue: none of the account's",
            queued(&[other]),
            |read| {
                assert_eq!(read.queued.requests, 0);
                assert_eq!(read.before.trading.equity().micros(), dollars(1_400));
            },
        ),
        allowed(
            "the trader's request paid (`Processed`, state 4): Phoenix is done with it",
            queued(&[Request {
                state: 4,
                ..our_request(dollars(300).unsigned_abs())
            }]),
            |read| assert_eq!(read.queued.requests, 0),
        ),
        Case {
            name: "a long of 1,000 lots of SOL and a short of 400 of ETH, at 1,100%: the \
                   positions in the configuration's order, nothing in BTC",
            venues: at(HEALTHY),
            views: HEDGED_IN_BAND.views(),
            expect: Ok(|read| assert_eq!(read.positions.0, [1_000, 0, -400])),
        },
        Case {
            name: "Phoenix open on SOL and BTC alone: two asset views, and nothing in the third \
                   place",
            venues: Venues {
                state: autopilot::opened_on(2),
                ..at(HEALTHY)
            },
            views: Trader {
                positions: [(1_000, 5_000), (0, 0), (0, 0)],
                ..HEDGED_IN_BAND
            }
            .views_on(2),
            expect: Ok(|read| assert_eq!(read.positions.0, [1_000, 0, 0])),
        },
        Case {
            name: "a trader without a position: Hawkeye's margin alone, no asset view",
            venues: at(HEALTHY),
            views: Trader {
                positions: [(0, 0); 3],
                ..HEDGED_IN_BAND
            }
            .views(),
            expect: Ok(|read| {
                assert_eq!(read.positions.0, [0; 3]);
                assert_eq!(read.before.trading.notional().micros(), 0);
            }),
        },
        Case {
            name: "Hawkeye's margin counting two positions, the pinned markets' views one: a \
                   position outside them, which the program refuses to leave out",
            venues: at(HEALTHY),
            views: phoenix::views(
                &phoenix::margin(1_400, 200, 2),
                &[phoenix::position(&phoenix::MARKETS[0], 5_000)],
            ),
            expect: Err(PhoenixError::UnpinnedPosition.into()),
        },
        Case {
            name: "Hawkeye's margin of another version, which the program refuses",
            venues: at(HEALTHY),
            views: {
                let mut views = in_band();
                views[0][8..10].copy_from_slice(&2_u16.to_le_bytes());
                views
            },
            expect: Err(PhoenixError::UnsupportedReturnVersion.into()),
        },
    ]
}

/// Cases of each action the rule returns.
fn action_cases() -> Vec<Case> {
    let action = |name, venues, views, expect: fn(&Read)| Case {
        name,
        venues,
        views,
        expect: Ok(expect),
    };
    let (free_equity, free_maintenance) = FREE;
    let (max_equity, max_maintenance) = ABOVE_MAX;
    vec![
        action(
            "a trader at 500%, below its minimum of 600%, the lending venue with room: a top-up \
             of $800 to the target of 900%",
            at(HEALTHY),
            autopilot::views(1_000, 200),
            |read| {
                assert_eq!(
                    read.action,
                    Action::TopUpTrading {
                        amount: Usd::from_micros(dollars(800))
                    }
                );
            },
        ),
        action(
            "lending 81% of the way to liquidation, above its trigger of 75%, and a trader with \
             $700 free above its target: a repayment of $700 from the trader's margin",
            at(ABOVE_TRIGGER),
            autopilot::views(free_equity, free_maintenance),
            |read| {
                assert_eq!(
                    read.action,
                    Action::RepayLending {
                        amount: Usd::from_micros(dollars(700))
                    }
                );
            },
        ),
        action(
            "a trader at 2,000%, above its maximum of 1,500%: $2,200 returned to lending, down \
             to the target",
            at(HEALTHY),
            autopilot::views(max_equity, max_maintenance),
            |read| {
                assert_eq!(
                    read.action,
                    Action::ReturnExcess {
                        amount: Usd::from_micros(dollars(2_200))
                    }
                );
            },
        ),
        action(
            "a trader at 500% with lending at its borrow cap: 45.08% of every position closed",
            at(AT_CAP),
            HEDGED.views(),
            |read| {
                assert!(matches!(
                    read.action,
                    Action::ReduceTrading { fraction } if fraction.get() == 4_508
                ));
            },
        ),
        action(
            "lending above its trigger and a trader at 1,100% with $400 free, short of the $500 \
             to the trigger: the deleverage order closes the hedge first, 73.24% of every \
             position, to free margin for lending",
            at(ABOVE_TRIGGER),
            HEDGED_IN_BAND.views(),
            |read| {
                assert!(matches!(
                    read.action,
                    Action::ReduceTrading { fraction } if fraction.get() == 7_324
                ));
            },
        ),
        action(
            "the same lending and a trader at 700% without a position: nothing free and no \
             hedge to close, so collateral to sell, which no instruction of the program does",
            at(ABOVE_TRIGGER),
            Trader {
                equity: 1_400,
                positions: [(0, 0); 3],
                ..HEDGED
            }
            .views(),
            |read| assert!(matches!(read.action, Action::ReduceLending { .. })),
        ),
        action(
            "a trader at 500% without a position and lending at its borrow cap: nothing the \
             autopilot can do, which the owner is told",
            at(AT_CAP),
            Trader {
                positions: [(0, 0); 3],
                ..HEDGED
            }
            .views(),
            |read| assert_eq!(read.action, Action::NoRemedy),
        ),
    ]
}

/// A case the program refuses with `error`, for a trader [`in_band`] with `venues`.
fn refused(name: &'static str, venues: Venues, error: impl Into<ProgramError>) -> Case {
    Case {
        name,
        venues,
        views: in_band(),
        expect: Err(error.into()),
    }
}

/// A case the program refuses with `error`, for Hawkeye's `views` [`at`] a healthy obligation.
fn refused_views(name: &'static str, views: Vec<Vec<u8>>, error: impl Into<ProgramError>) -> Case {
    Case {
        name,
        venues: at(HEALTHY),
        views,
        expect: Err(error.into()),
    }
}

/// [`at`] a healthy obligation, Phoenix's withdraw queue holding `requests`.
fn queued_venues(requests: &[Request]) -> Venues {
    Venues {
        queue: autopilot::withdraw_queue(requests),
        ..at(HEALTHY)
    }
}

/// Another trader's request of $1,000, waiting.
const OTHERS: Request = Request {
    trader: [0x77; 32],
    amount: 1_000_000_000,
    state: QUEUED,
};

/// [`at`] a healthy obligation, Phoenix's withdraw queue holding `nodes`, each at its index
/// with the request it holds and the index of the next, the deque from `head` counting
/// `size`: a queue whose links are not its array's order.
fn linked_queue(nodes: &[(u32, Request, u32)], head: u32, size: u64) -> Venues {
    let mut venues = queued_venues(&[]);
    let data = &mut venues.queue.data;
    for &(index, request, next) in nodes {
        let node = 144 + 104 * usize::try_from(index - 1).unwrap();
        data[node + 4..node + 8].copy_from_slice(&next.to_le_bytes());
        data[node + 8..node + 40].copy_from_slice(&request.trader);
        data[node + 72..node + 80].copy_from_slice(&request.amount.to_le_bytes());
        data[node + 98] = request.state;
    }
    data[120..124].copy_from_slice(&head.to_le_bytes());
    data[128..136].copy_from_slice(&size.to_le_bytes());
    venues
}

/// What a trader [`in_band`] reads with the account's request of $300 counted as paid: its
/// fee of $0.50 too, so $1,099.50 of equity and one request.
fn paid_300(read: &Read) {
    assert_eq!(read.queued.requests, 1);
    assert_eq!(read.queued.amount, dollars(300).unsigned_abs());
    assert_eq!(read.before.trading.equity().micros(), 1_099_500_000);
}

/// An amount of whole dollars of USDC in klend's `_sf` units: its token units times 2^60.
fn sf(whole: u64) -> PodU128 {
    PodU128::from_primitive(u128::from(whole) * u128::from(USDC.unsigned_abs()) * DOLLAR)
}

/// klend's origination fee of 0.5%, as a rate times 2^60.
const HALF_PERCENT_SF: u64 = 5_764_607_523_034_234;

/// Cases of klend's origination fee in the room to borrow: its rounding, its least amount,
/// and the borrow it refuses (B12).
fn fee_cases() -> Vec<Case> {
    vec![
        allowed(
            "a fee of 0.5% and $300.000038 of room in the reserve: a borrow of $298.507501 \
             owes $1.492537505 of fee, which rounds half up to $1.492538, and its debt of \
             $300.000039 exceeds the room, so $298.5075 more",
            with_reserve(|reserve| {
                reserve.config.fees.origination_fee_sf = HALF_PERCENT_SF;
                reserve.config.borrow_limit = 300_000_038;
            }),
            |read| assert_eq!(lending(read)[2], dollars(4_000) + 298_507_500),
        ),
        allowed(
            "a fee of one part in 2^60, which no borrow's fee reaches a unit at: klend charges a \
             unit at least, so of the band's $999.999999 of room a borrow receives $999.999998",
            with_reserve(|reserve| reserve.config.fees.origination_fee_sf = 1),
            |read| assert_eq!(lending(read)[2], dollars(5_000) - 2),
        ),
        allowed(
            "a fee of 0.5% and two units of room in the reserve: a borrow of one unit owes a \
             unit of fee, not less than itself, which klend refuses, and a borrow of two owes \
             three in all: no room",
            with_reserve(|reserve| {
                reserve.config.fees.origination_fee_sf = HALF_PERCENT_SF;
                reserve.config.borrow_limit = 2;
            }),
            |read| assert_eq!(lending(read)[2], dollars(4_000)),
        ),
    ]
}

/// Cases of the reserve's liquidity: the fees it keeps out, what its withdrawal queue claims,
/// and the debt withdrawal cap where klend refuses every borrow (B12).
fn reserve_cases() -> Vec<Case> {
    vec![
        allowed(
            "a reserve that lends until 80% of its liquidity is lent: $1,500 in its vault and \
             $2,000 lent, less the fees it keeps, $300 of the protocol's, $150 of referrers' \
             and $50 of referrers' pending, is $3,000 of liquidity, so a unit less than $400 \
             more",
            with_reserve(|reserve| {
                reserve.liquidity.total_available_amount = dollars(1_500).unsigned_abs();
                reserve.liquidity.borrowed_amount_sf = sf(2_000);
                reserve.liquidity.accumulated_protocol_fees_sf = sf(300);
                reserve.liquidity.accumulated_referrer_fees_sf = sf(150);
                reserve.liquidity.pending_referrer_fees_sf = sf(50);
                reserve.config.utilization_limit_block_borrowing_above_pct = 80;
            }),
            |read| assert_eq!(lending(read)[2], dollars(4_400) - 1),
        ),
        allowed(
            "half the reserve's collateral tokens queued for withdrawal, its liquidity \
             $1,399.999998 and a fraction of a unit: the liquidity rounds up to a unit and its \
             half up again, so the queue claims $700 of the $1,000 in the vault, and $300 more",
            with_reserve(|reserve| {
                reserve.liquidity.total_available_amount = dollars(1_000).unsigned_abs();
                reserve.liquidity.borrowed_amount_sf =
                    PodU128::from_primitive(399_999_998 * DOLLAR + 1);
                reserve.collateral.mint_total_supply = 2_000_000_000;
                reserve.withdraw_queue.queued_collateral_amount = 1_000_000_000;
            }),
            |read| assert_eq!(lending(read)[2], dollars(4_300)),
        ),
        allowed(
            "$100 of collateral tokens queued while none circulate: klend's first exchange \
             rate, one for one, so the queue claims $100 of the $500 in the vault, and $400 \
             more",
            with_reserve(|reserve| {
                reserve.liquidity.total_available_amount = dollars(500).unsigned_abs();
                reserve.withdraw_queue.queued_collateral_amount = dollars(100).unsigned_abs();
            }),
            |read| assert_eq!(lending(read)[2], dollars(4_400)),
        ),
        allowed(
            "$1,000 in the reserve's vault, nothing lent, and $1,000 of fees it keeps: no \
             liquidity, by which klend divides to check utilization even without a limit, so \
             no room",
            with_reserve(|reserve| {
                reserve.liquidity.total_available_amount = dollars(1_000).unsigned_abs();
                reserve.liquidity.accumulated_protocol_fees_sf = sf(1_000);
            }),
            |read| assert_eq!(lending(read)[2], dollars(4_000)),
        ),
        allowed(
            "the same vault with $1,500 of fees it keeps, more than its liquidity, which klend \
             fails to compute: no room",
            with_reserve(|reserve| {
                reserve.liquidity.total_available_amount = dollars(1_000).unsigned_abs();
                reserve.liquidity.accumulated_protocol_fees_sf = sf(1_500);
            }),
            |read| assert_eq!(lending(read)[2], dollars(4_000)),
        ),
        allowed(
            "a debt withdrawal cap of -$100 a day, with -$500 counted in its interval for \
             repayments: klend lends nothing under a negative cap, so no room",
            with_reserve(|reserve| {
                let cap = &mut reserve.config.debt_withdrawal_cap;
                cap.config_capacity = dollars(-100);
                cap.current_total = dollars(-500);
                cap.last_interval_start_timestamp = (NOW - 3_600).unsigned_abs();
                cap.config_interval_length_seconds = 86_400;
            }),
            |read| assert_eq!(lending(read)[2], dollars(4_000)),
        ),
        allowed(
            "the cap of $600 a day, $450 of it taken, its interval starting an hour after the \
             moment: klend lends nothing before its interval starts, so no room",
            with_reserve(|reserve| cap(reserve, NOW + 3_600)),
            |read| assert_eq!(lending(read)[2], dollars(4_000)),
        ),
    ]
}

/// Cases of the obligation's read: both accounts' price checks, the debt token's decimals and
/// borrow factor, which limit binds, and klend's discriminators (B12).
fn obligation_cases() -> Vec<Case> {
    let empty = Values {
        collateral: 0,
        debt: 0,
        allowed: 0,
        liquidation: 0,
    };
    vec![
        allowed(
            "the obligation's prices pass every check and the debt reserve's only those \
             liquidation needs: klend lends only when both pass all, so the health counts but \
             there is no room",
            with_reserve(|reserve| {
                reserve.last_update.price_status = PriceChecks::LIQUIDATION.bits();
            }),
            |read| assert_eq!(lending(read), [10_000, 4_000, 4_000, 8_000].map(dollars)),
        ),
        Case {
            name: "a debt token of 39 decimals: ten to that power exceeds what the program \
                   computes in, which it refuses even for an obligation that holds nothing",
            venues: Venues {
                obligation: kamino::obligation_at(empty, |_| {}),
                debt_reserve: autopilot::debt_reserve_with(|reserve| {
                    reserve.liquidity.mint_decimals = 39;
                }),
                ..at(HEALTHY)
            },
            views: in_band(),
            expect: Err(BallastError::MathOverflow.into()),
        },
        allowed(
            "a borrow factor of 50%: klend weighs debt at its price at least, as at 100%",
            with_reserve(|reserve| reserve.config.borrow_factor_pct = 50),
            |read| {
                assert_eq!(
                    lending(read),
                    [
                        dollars(10_000),
                        dollars(4_000),
                        dollars(5_000) - 1,
                        dollars(8_000)
                    ]
                );
            },
        ),
        allowed(
            "klend allowing $4,500 and under half a unit of debt, below the band's cap of \
             $5,000: the obligation's own limit, rounded down, binds, so a unit less than $500 \
             more",
            with_obligation(|obligation| {
                obligation.allowed_borrow_value_sf =
                    PodU128::from_primitive(4_500 * DOLLAR + DOLLAR / 2_000_000);
            }),
            |read| assert_eq!(lending(read)[2], dollars(4_500) - 1),
        ),
        allowed(
            "an obligation liquidated at $6,000: the band's trigger of 75% of it, $4,500, binds \
             below the cap of $5,000, so a unit less than $500 more",
            at(Values {
                liquidation: 6_000,
                ..HEALTHY
            }),
            |read| assert_eq!(lending(read)[2], dollars(4_500) - 1),
        ),
        allowed(
            "$4,000 of debt where klend allows $3,500: no room, and the allowed debt stays \
             klend's own, below the debt",
            at(Values {
                allowed: 3_500,
                ..HEALTHY
            }),
            |read| assert_eq!(lending(read), [10_000, 4_000, 3_500, 8_000].map(dollars)),
        ),
        refused(
            "an obligation without klend's discriminator of obligations, which the program \
             refuses",
            {
                let mut venues = at(HEALTHY);
                venues.obligation.data[0] ^= 0xFF;
                venues
            },
            KaminoError::WrongKlendAccountType,
        ),
        refused(
            "a debt reserve without klend's discriminator of reserves, which the program \
             refuses",
            {
                let mut venues = at(HEALTHY);
                venues.debt_reserve.data[0] ^= 0xFF;
                venues
            },
            KaminoError::WrongKlendAccountType,
        ),
    ]
}

/// Cases of Phoenix's withdraw queue: its size and discriminant, its links, and the states
/// that count as waiting (B12).
fn queue_cases() -> Vec<Case> {
    let unreadable = || PhoenixError::UnreadableWithdrawQueue;
    vec![
        refused(
            "Phoenix's withdraw queue eight bytes longer than its 2,048 nodes, which the \
             program refuses",
            {
                let mut venues = queued_venues(&[]);
                venues.queue.data.extend_from_slice(&[0; 8]);
                venues
            },
            unreadable(),
        ),
        refused(
            "a withdraw queue that does not start with Phoenix's discriminant, which the \
             program refuses",
            {
                let mut venues = queued_venues(&[]);
                venues.queue.data[0] ^= 0xFF;
                venues
            },
            unreadable(),
        ),
        refused(
            "a queue that counts 2,049 requests, more than its nodes, though its one node links \
             to itself, which the program refuses",
            linked_queue(&[(1, OTHERS, 1)], 1, 2_049),
            unreadable(),
        ),
        refused(
            "a queue of one request whose head is node 0, which names no node, which the \
             program refuses",
            linked_queue(&[], 0, 1),
            unreadable(),
        ),
        refused(
            "a queue of one request whose head is node 2,049, beyond its nodes, which the \
             program refuses",
            linked_queue(&[], 2_049, 1),
            unreadable(),
        ),
        allowed(
            "the trader's request of $300 in state 9, which Phoenix does not name: only paid, \
             rejected, dropped and canceled are finished, so it counts as waiting",
            queued_venues(&[Request {
                state: 9,
                ..our_request(dollars(300).unsigned_abs())
            }]),
            paid_300,
        ),
        allowed(
            "a queue of two whose head is node 2, another trader's, linking to node 5, the \
             trader's request of $300: the walk follows the links from the head",
            linked_queue(
                &[
                    (2, OTHERS, 5),
                    (5, our_request(dollars(300).unsigned_abs()), 0),
                ],
                2,
                2,
            ),
            paid_300,
        ),
    ]
}

/// Cases of Hawkeye's views: their magic, length and flags, the market each is of, what
/// counts a market as held, and the margin's fields the health takes (B12).
fn view_cases() -> Vec<Case> {
    let unexpected = || PhoenixError::UnexpectedReturnData;
    let edited = |edit: fn(&mut Vec<Vec<u8>>)| {
        let mut views = in_band();
        edit(&mut views);
        views
    };
    let mut margin = phoenix::margin(1_400, 200, 1);
    margin.collateral_quote_lots = dollars(1_500);
    vec![
        refused_views(
            "Hawkeye's margin with a magic not the margin's, which the program refuses",
            edited(|views| views[0][0] ^= 0xFF),
            unexpected(),
        ),
        refused_views(
            "the first market's view with a magic not an asset view's, which the program \
             refuses",
            edited(|views| views[1][0] ^= 0xFF),
            unexpected(),
        ),
        refused_views(
            "Hawkeye's margin, version 1, eight bytes longer than its 112, which the program \
             refuses",
            edited(|views| views[0].extend_from_slice(&[0; 8])),
            unexpected(),
        ),
        refused_views(
            "the first market's view, version 1, eight bytes longer than its 128, which the \
             program refuses",
            edited(|views| views[1].extend_from_slice(&[0; 8])),
            unexpected(),
        ),
        refused_views(
            "Hawkeye's margin whose flag of liquidation is 2, neither 0 nor 1, which the \
             program refuses",
            edited(|views| views[0][14] = 2),
            unexpected(),
        ),
        refused_views(
            "the first market's view whose flag of a position or orders is 2, neither 0 nor 1, \
             which the program refuses",
            edited(|views| views[1][14] = 2),
            unexpected(),
        ),
        refused_views(
            "the first market's place answered by a view of the second market's asset, which \
             the program refuses",
            edited(|views| views[1][8..12].copy_from_slice(&1_u32.to_le_bytes())),
            PhoenixError::WrongAsset,
        ),
        Case {
            name: "orders resting on the first market and no position: Hawkeye's margin counts \
                   the market, its view says so by its flag with no lots, so nothing is left \
                   out and nothing is held",
            venues: at(HEALTHY),
            views: phoenix::views(
                &phoenix::margin(1_400, 200, 1),
                &[ViewAssetReturn {
                    has_position_or_orders: 1,
                    ..phoenix::position(&phoenix::MARKETS[0], 0)
                }],
            ),
            expect: Ok(|read| {
                assert_eq!(read.positions.0, [0; 3]);
                assert_eq!(read.before.trading.notional().micros(), 0);
            }),
        },
        Case {
            name: "$1,500 of collateral that Phoenix counts as $1,400: equity is the effective \
                   collateral, $1,400",
            venues: at(HEALTHY),
            views: phoenix::views(&margin, &[phoenix::position(&phoenix::MARKETS[0], 5_000)]),
            expect: Ok(|read| {
                assert_eq!(read.before.trading.equity().micros(), dollars(1_400));
            }),
        },
        allowed(
            "the trader's request of $1,200 in the queue, beyond the $1,000 it may withdraw: \
             with its fee of $0.50 counted as paid, $199.50 of equity and nothing more to \
             withdraw, not less than nothing",
            queued_venues(&[our_request(dollars(1_200).unsigned_abs())]),
            |read| {
                assert_eq!(read.before.trading.equity().micros(), 199_500_000);
                assert_eq!(read.before.trading.withdrawable().micros(), 0);
            },
        ),
    ]
}
