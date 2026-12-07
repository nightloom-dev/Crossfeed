//! Events (ADR 0005): `vectors/events.json`, for the SDK's decoder, and
//! `docs/reference/events.md`.
//!
//! The vectors hold the instruction data of the events this program emits and what each
//! decodes to; data that decodes to a newer version or to an unknown event; and data that is
//! not an event. Cases for the reader's walk over a transaction's inner instructions are the
//! SDK's (`packages/sdk/test/events.test.ts`).

use std::fmt::Write;

use ballast_math::{LendingHealth, TradingHealth, Usd};
use ballast_program::clock::Now;
use ballast_program::events::{
    self, DecisionHealth, Event, FundsMoved, FundsOperation, Header, Health, HealthKind,
    LendingHealthData, Moved, OrderAction, OrderSent, Protected, Protection, SettingsChange,
    SettingsChanged, TradingHealthData, VenueOpened, WithdrawalFinished, WithdrawalUnpaid,
};
use ballast_program::state::{SettingsData, VenueKind};
use ballast_program::venues::phoenix::address::USDC_MINT;
use pinocchio::pubkey::Pubkey;
use pinocchio_pubkey::pubkey;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};

use crate::json::{self, backtested, hex, key};
use crate::markdown::{self, Places};
use crate::source::{Field, FieldType, SOURCE};

/// A time in the fixtures: 2025-12-06.
const NOW: i64 = 1_765_000_000;
/// The slot in the fixtures.
const SLOT: u64 = 385_000_000;
/// The account the fixture events are about.
const ACCOUNT: [u8; 32] = [7; 32];
/// The collateral token, JLP.
const JLP_MINT: Pubkey = pubkey!("27G8MtK7VtTcCHkpASjSDdkWWYfoqT6ggEuKidVJidD4");

/// `vectors/events.json`.
pub(crate) fn vectors() -> String {
    json::file(
        &json::about("Golden vectors for readers of Ballast events (ADR 0005)"),
        &[],
        &[
            ("events", known()),
            ("newer", newer()),
            ("unknown", unknown()),
            ("rejected", rejected()),
        ],
    )
}

fn at(unix_timestamp: i64) -> Now {
    Now {
        slot: SLOT,
        unix_timestamp,
    }
}

/// Every event type and version, with every value of its enumerations and extreme values.
fn known() -> Vec<Value> {
    [
        settings_changed(),
        venue_opened(),
        funds_moved(),
        order_sent(),
        protected(),
        withdrawal_finished(),
        withdrawal_unpaid(),
    ]
    .concat()
}

/// `SettingsChanged`, version 1.
fn settings_changed() -> Vec<Value> {
    let riskier = SettingsData {
        mode: 0,
        ..backtested()
    };
    let delay = 3_600;
    let mut unknown_change = SettingsChanged::new(
        &ACCOUNT,
        5,
        at(NOW),
        SettingsChange::Applied,
        NOW,
        backtested(),
    );
    unknown_change.change = 250;
    let cases = [
        (
            "the account is created",
            SettingsChanged::new(
                &ACCOUNT,
                1,
                at(NOW),
                SettingsChange::Created,
                NOW,
                backtested(),
            ),
        ),
        (
            "safer settings apply at once",
            SettingsChanged::new(
                &ACCOUNT,
                2,
                at(NOW + 60),
                SettingsChange::Applied,
                NOW + 60,
                SettingsData {
                    deleverage_order: 1,
                    ..backtested()
                },
            ),
        ),
        (
            "riskier settings wait for the delay",
            SettingsChanged::new(
                &ACCOUNT,
                3,
                at(NOW + 120),
                SettingsChange::Scheduled,
                NOW + 120 + delay,
                riskier,
            ),
        ),
        (
            "pending settings are applied after the delay",
            SettingsChanged::new(
                &ACCOUNT,
                4,
                at(NOW + 120 + delay + 5),
                SettingsChange::AppliedAfterDelay,
                NOW + 120 + delay,
                riskier,
            ),
        ),
        ("a change value this reader does not know", unknown_change),
        ("every field zero but the version", zero()),
        ("every field at its largest", largest()),
        ("every signed field at its smallest", smallest()),
    ];
    cases
        .iter()
        .map(|(case, event)| {
            json!({
                "case": case,
                "data": hex(&data(event)),
                "event": settings_changed_json(event, &[]),
            })
        })
        .collect()
}

/// `VenueOpened`, version 1.
fn venue_opened() -> Vec<Value> {
    let opened = |seq, venue, reopened| VenueOpened::new(&ACCOUNT, seq, at(NOW), venue, reopened);
    let mut unknown_venue = opened(4, VenueKind::Kamino, false);
    unknown_venue.venue = 250;
    let mut largest = VenueOpened::new(
        &[0xFF; 32],
        u64::MAX,
        Now {
            slot: u64::MAX,
            unix_timestamp: i64::MAX,
        },
        VenueKind::Phoenix,
        true,
    );
    largest.venue = u8::MAX;
    [
        ("Kamino is opened", opened(2, VenueKind::Kamino, false)),
        ("Phoenix is opened", opened(3, VenueKind::Phoenix, false)),
        (
            "Kamino's obligation is created again",
            opened(9, VenueKind::Kamino, true),
        ),
        ("a venue this reader does not know", unknown_venue),
        ("every field at its largest", largest),
    ]
    .iter()
    .map(|(case, event)| {
        json!({
            "case": case,
            "data": hex(&data(event)),
            "event": venue_opened_json(event, &[]),
        })
    })
    .collect()
}

/// `FundsMoved`, version 1.
fn funds_moved() -> Vec<Value> {
    [funds_moved_operations(), funds_moved_values()]
        .concat()
        .iter()
        .map(|(case, event)| {
            json!({
                "case": case,
                "data": hex(&data(event)),
                "event": funds_moved_json(event, &[]),
            })
        })
        .collect()
}

/// `FundsMoved` of every operation, with the health each reads: none, the lending venue's,
/// or the trading venue's, its equity negative.
fn funds_moved_operations() -> Vec<(&'static str, FundsMoved)> {
    use FundsOperation::{
        Borrow, ClaimMargin, CloseTokenAccount, DepositCollateral, DepositMargin, Repay,
        WithdrawCollateral, WithdrawLamports, WithdrawMargin, WithdrawTokens,
    };

    let usd = |dollars: i64| Usd::from_micros(dollars * 1_000_000);
    let lending = Health::lending(
        &LendingHealth::new(usd(10_000), usd(4_000), usd(7_000), usd(8_000)).unwrap(),
    );
    let trading = Health::trading(
        &TradingHealth::new(usd(-250), usd(1_000), usd(2_000), usd(20_000), usd(0)).unwrap(),
    );
    let none = Health::NONE;
    let usdc = USDC_MINT;
    let moved = |operation, mint, health| Moved {
        operation,
        mint,
        amount: 1_000_000,
        queued: false,
        health,
    };
    let cases = [
        (
            "JLP is deposited as collateral",
            moved(DepositCollateral, JLP_MINT, none),
        ),
        (
            "collateral is withdrawn",
            moved(WithdrawCollateral, JLP_MINT, lending),
        ),
        ("USDC is borrowed", moved(Borrow, usdc, lending)),
        ("debt is repaid", moved(Repay, usdc, none)),
        (
            "USDC is deposited as margin",
            moved(DepositMargin, usdc, none),
        ),
        (
            "margin is withdrawn at once",
            moved(WithdrawMargin, usdc, trading),
        ),
        (
            "a margin withdrawal is queued",
            Moved {
                queued: true,
                ..moved(WithdrawMargin, usdc, trading)
            },
        ),
        (
            "a queued withdrawal is claimed",
            moved(ClaimMargin, usdc, none),
        ),
        (
            "tokens go to the owner",
            moved(WithdrawTokens, JLP_MINT, none),
        ),
        (
            "a token account is closed, its rent in lamports",
            Moved {
                amount: 2_039_280,
                ..moved(CloseTokenAccount, JLP_MINT, none)
            },
        ),
        (
            "lamports go to the owner",
            moved(WithdrawLamports, [0; 32], none),
        ),
    ];
    cases
        .iter()
        .zip(2..)
        .map(|((case, moved), seq)| (*case, FundsMoved::new(&ACCOUNT, seq, at(NOW), moved)))
        .collect()
}

/// `FundsMoved` with values a reader does not know, and at the extremes of its fields.
fn funds_moved_values() -> Vec<(&'static str, FundsMoved)> {
    let mut unknown_operation = repaid();
    unknown_operation.operation = 250;
    let mut unknown_health = repaid();
    unknown_health.health = every_health(250, 1_000_000);
    let mut smallest = repaid();
    smallest.header.unix_timestamp = i64::MIN.into();
    smallest.health = every_health(HealthKind::Trading as u8, i64::MIN);
    vec![
        ("an operation this reader does not know", unknown_operation),
        ("a health this reader does not know", unknown_health),
        ("every field zero but the version", funds_moved_zero()),
        ("every field at its largest", funds_moved_largest()),
        ("every signed field at its smallest", smallest),
    ]
}

/// A health of `kind` with every value `value`, in both of its fields.
fn every_health(kind: u8, value: i64) -> Health {
    Health {
        kind,
        lending: LendingHealthData {
            collateral: value.into(),
            debt: value.into(),
            allowed_debt: value.into(),
            liquidation_debt: value.into(),
        },
        trading: TradingHealthData {
            equity: value.into(),
            maintenance: value.into(),
            initial: value.into(),
            notional: value.into(),
            withdrawable: value.into(),
        },
    }
}

fn funds_moved_zero() -> FundsMoved {
    let mut event = FundsMoved::new(
        &[0; 32],
        0,
        Now {
            slot: 0,
            unix_timestamp: 0,
        },
        &Moved {
            operation: FundsOperation::DepositCollateral,
            mint: [0; 32],
            amount: 0,
            queued: false,
            health: Health::NONE,
        },
    );
    event.operation = 0;
    event
}

fn funds_moved_largest() -> FundsMoved {
    let mut event = FundsMoved::new(
        &[0xFF; 32],
        u64::MAX,
        Now {
            slot: u64::MAX,
            unix_timestamp: i64::MAX,
        },
        &Moved {
            operation: FundsOperation::WithdrawLamports,
            mint: [0xFF; 32],
            amount: u64::MAX,
            queued: true,
            health: every_health(u8::MAX, i64::MAX),
        },
    );
    event.operation = u8::MAX;
    event
}

/// `OrderSent`, version 1.
fn order_sent() -> Vec<Value> {
    [order_sent_actions(), order_sent_values()]
        .concat()
        .iter()
        .map(|(case, event)| {
            json!({
                "case": case,
                "data": hex(&data(event)),
                "event": order_sent_json(event, &[]),
            })
        })
        .collect()
}

/// `OrderSent` of every action, on each market of the fixtures: an order that may add to a
/// position, with the trading health read after it; a reduce-only order and a cancellation,
/// without.
fn order_sent_actions() -> Vec<(&'static str, OrderSent)> {
    let usd = |dollars: i64| Usd::from_micros(dollars * 1_000_000);
    let trading = Health::trading(
        &TradingHealth::new(usd(10_000), usd(1_000), usd(2_000), usd(20_000), usd(8_000)).unwrap(),
    );
    let order = |side, base_lots, price_limit| events::Order {
        side,
        base_lots,
        price_limit,
    };
    let sent = |seq, action, asset_id, order, health| {
        OrderSent::new(&ACCOUNT, seq, at(NOW), action, asset_id, order, health)
    };
    vec![
        (
            "a buy of SOL is placed, with the health after it",
            sent(2, OrderAction::Placed, 0, order(0, 10, 16_800), trading),
        ),
        (
            "a sell of BTC is placed",
            sent(3, OrderAction::Placed, 1, order(1, 2, 950_000), trading),
        ),
        ("a reduce-only sell of SOL is sent", reduced()),
        (
            "the orders on ETH are cancelled",
            sent(
                5,
                OrderAction::Cancelled,
                2,
                events::Order::NONE,
                Health::NONE,
            ),
        ),
    ]
}

/// `OrderSent` with values a reader does not know, and at the extremes of its fields.
fn order_sent_values() -> Vec<(&'static str, OrderSent)> {
    let mut unknown_action = reduced();
    unknown_action.action = 250;
    let mut unknown_side = reduced();
    unknown_side.side = 250;
    let mut zero = OrderSent::new(
        &[0; 32],
        0,
        Now {
            slot: 0,
            unix_timestamp: 0,
        },
        OrderAction::Placed,
        0,
        events::Order::NONE,
        Health::NONE,
    );
    zero.action = 0;
    let mut largest = OrderSent::new(
        &[0xFF; 32],
        u64::MAX,
        Now {
            slot: u64::MAX,
            unix_timestamp: i64::MAX,
        },
        OrderAction::Cancelled,
        u32::MAX,
        events::Order {
            side: u8::MAX,
            base_lots: u64::MAX,
            price_limit: u64::MAX,
        },
        every_health(u8::MAX, i64::MAX),
    );
    largest.action = u8::MAX;
    let mut smallest = reduced();
    smallest.header.unix_timestamp = i64::MIN.into();
    smallest.health = every_health(HealthKind::Trading as u8, i64::MIN);
    vec![
        ("an action this reader does not know", unknown_action),
        ("a side this reader does not know", unknown_side),
        ("every field zero but the version", zero),
        ("every field at its largest", largest),
        ("every signed field at its smallest", smallest),
    ]
}

/// `Protected`, version 1.
fn protected() -> Vec<Value> {
    [protected_remedies(), protected_values()]
        .concat()
        .iter()
        .map(|(case, event)| {
            json!({
                "case": case,
                "data": hex(&data(event)),
                "event": protected_json(event, &[]),
            })
        })
        .collect()
}

/// A caller of the autopilot: a keeper.
const KEEPER: [u8; 32] = [9; 32];

/// `Protected` of every remedy (ADR 0009), with both venues' health before and after it, in
/// base units of USDC.
fn protected_remedies() -> Vec<(&'static str, Protected)> {
    let usdc = |units: i64| Usd::from_micros(units * 1_000_000);
    let health = |debt: i64, equity: i64| {
        DecisionHealth::new(
            &LendingHealth::new(usdc(10_002), usdc(debt), usdc(7_001), usdc(9_002)).unwrap(),
            &TradingHealth::new(
                usdc(equity),
                usdc(1_000),
                usdc(2_000),
                usdc(20_000),
                usdc(0),
            )
            .unwrap(),
        )
    };
    let protection = |remedy, amount, before, after| Protection {
        remedy,
        caller: KEEPER,
        amount,
        fraction_bps: 0,
        queued: false,
        before,
        after,
    };
    let cases = [
        (
            "top_up_trading borrowed 1,100 USDC and deposited it as margin",
            protection(
                0x41,
                1_100_000_000,
                health(4_001, 900),
                health(5_101, 2_000),
            ),
        ),
        (
            "repay_lending repaid 500 USDC that Phoenix paid at once",
            protection(
                0x42,
                500_000_000,
                health(8_600, 5_000),
                health(8_100, 4_500),
            ),
        ),
        (
            "repay_lending asked for 500 USDC that Phoenix queued: nothing repaid yet",
            Protection {
                queued: true,
                ..protection(
                    0x42,
                    500_000_000,
                    health(8_600, 5_000),
                    health(8_600, 4_500),
                )
            },
        ),
        (
            "return_excess repaid 2,000 USDC of excess margin",
            protection(
                0x43,
                2_000_000_000,
                health(4_001, 9_000),
                health(2_001, 7_000),
            ),
        ),
        (
            "reduce_trading closed half of each position",
            Protection {
                fraction_bps: 5_000,
                ..protection(0x44, 0, health(7_001, 900), health(7_001, 880))
            },
        ),
    ];
    cases
        .iter()
        .zip(2..)
        .map(|((case, protection), seq)| {
            (*case, Protected::new(&ACCOUNT, seq, at(NOW), protection))
        })
        .collect()
}

/// `Protected` at the extremes of its fields.
fn protected_values() -> Vec<(&'static str, Protected)> {
    let every = |value: i64| {
        let health = every_health(HealthKind::None as u8, value);
        DecisionHealth {
            lending: health.lending,
            trading: health.trading,
        }
    };
    let protection = |caller, amount, fraction_bps, queued, value| Protection {
        remedy: 0,
        caller,
        amount,
        fraction_bps,
        queued,
        before: every(value),
        after: every(value),
    };
    let zero = Protected::new(
        &[0; 32],
        0,
        Now {
            slot: 0,
            unix_timestamp: 0,
        },
        &protection([0; 32], 0, 0, false, 0),
    );
    let mut largest = Protected::new(
        &[0xFF; 32],
        u64::MAX,
        Now {
            slot: u64::MAX,
            unix_timestamp: i64::MAX,
        },
        &protection([0xFF; 32], u64::MAX, u32::MAX, true, i64::MAX),
    );
    largest.remedy = u8::MAX;
    let smallest = Protected::new(
        &ACCOUNT,
        2,
        Now {
            slot: SLOT,
            unix_timestamp: i64::MIN,
        },
        &protection(KEEPER, 1, 1, false, i64::MIN),
    );
    vec![
        ("every field zero but the version", zero),
        ("every field at its largest", largest),
        ("every signed field at its smallest", smallest),
    ]
}

/// A top-up of 1,100 USDC.
fn topped_up() -> Protected {
    protected_remedies()[0].1
}

/// `WithdrawalFinished`, version 1.
fn withdrawal_finished() -> Vec<Value> {
    let finished = |seq, remedy, amounts| {
        WithdrawalFinished::new(&ACCOUNT, seq, at(NOW), &KEEPER, remedy, amounts)
    };
    let zero = WithdrawalFinished::new(
        &[0; 32],
        0,
        Now {
            slot: 0,
            unix_timestamp: 0,
        },
        &[0; 32],
        0,
        [0; 3],
    );
    let largest = WithdrawalFinished::new(
        &[0xFF; 32],
        u64::MAX,
        Now {
            slot: u64::MAX,
            unix_timestamp: i64::MAX,
        },
        &[0xFF; 32],
        u8::MAX,
        [u64::MAX; 3],
    );
    let mut smallest = finished(9, 0x42, [1; 3]);
    smallest.header.unix_timestamp = i64::MIN.into();
    [
        (
            "the payout of repay_lending's 25 USDC was found and repaid",
            finished(3, 0x42, [25_000_000; 3]),
        ),
        (
            "the payout of return_excess repaid the whole debt, 20 USDC; the rest stays",
            finished(4, 0x43, [25_000_000, 25_000_000, 20_000_000]),
        ),
        (
            "the obligation had no debt: the payout stays in the account",
            finished(5, 0x42, [25_000_000, 25_000_000, 0]),
        ),
        (
            "the window passed without the payout: the record is cleared",
            finished(6, 0x42, [25_000_000, 0, 0]),
        ),
        ("every field zero but the version", zero),
        ("every field at its largest", largest),
        ("every signed field at its smallest", smallest),
    ]
    .iter()
    .map(|(case, event)| {
        json!({
            "case": case,
            "data": hex(&data(event)),
            "event": withdrawal_finished_json(event, &[]),
        })
    })
    .collect()
}

/// `WithdrawalUnpaid`, version 1.
fn withdrawal_unpaid() -> Vec<Value> {
    let zero = WithdrawalUnpaid::new(
        &[0; 32],
        0,
        Now {
            slot: 0,
            unix_timestamp: 0,
        },
        &[0; 32],
        0,
        [0; 2],
    );
    let largest = WithdrawalUnpaid::new(
        &[0xFF; 32],
        u64::MAX,
        Now {
            slot: u64::MAX,
            unix_timestamp: i64::MAX,
        },
        &[0xFF; 32],
        u8::MAX,
        [u64::MAX; 2],
    );
    let mut smallest = missed();
    smallest.header.unix_timestamp = i64::MIN.into();
    [
        (
            "the payout of repay_lending's 25 USDC was not in the account named",
            missed(),
        ),
        ("every field zero but the version", zero),
        ("every field at its largest", largest),
        ("every signed field at its smallest", smallest),
    ]
    .iter()
    .map(|(case, event)| {
        json!({
            "case": case,
            "data": hex(&data(event)),
            "event": withdrawal_unpaid_json(event, &[]),
        })
    })
    .collect()
}

/// The payout of 25 USDC missed in the fixtures' slot: clearable 150 slots later.
fn missed() -> WithdrawalUnpaid {
    WithdrawalUnpaid::new(
        &ACCOUNT,
        3,
        at(NOW),
        &KEEPER,
        0x42,
        [25_000_000, SLOT + 150],
    )
}

/// A reduce-only sell of 10 base lots of SOL, down to 16,000 ticks.
fn reduced() -> OrderSent {
    OrderSent::new(
        &ACCOUNT,
        4,
        at(NOW),
        OrderAction::Reduced,
        0,
        events::Order {
            side: 1,
            base_lots: 10,
            price_limit: 16_000,
        },
        Health::NONE,
    )
}

fn zero() -> SettingsChanged {
    let mut event = SettingsChanged::new(
        &[0; 32],
        0,
        Now {
            slot: 0,
            unix_timestamp: 0,
        },
        SettingsChange::Created,
        0,
        SettingsData::ZERO,
    );
    event.change = 0;
    event
}

fn largest() -> SettingsChanged {
    let mut event = SettingsChanged::new(
        &[0xFF; 32],
        u64::MAX,
        Now {
            slot: u64::MAX,
            unix_timestamp: i64::MAX,
        },
        SettingsChange::AppliedAfterDelay,
        i64::MAX,
        json::largest(),
    );
    event.change = u8::MAX;
    event
}

fn smallest() -> SettingsChanged {
    SettingsChanged::new(
        &ACCOUNT,
        1,
        at(i64::MIN),
        SettingsChange::Scheduled,
        i64::MIN,
        SettingsData {
            return_threshold: i64::MIN.into(),
            ..backtested()
        },
    )
}

/// A known event with a newer version: the reader decodes the fields it knows and keeps the
/// rest.
fn newer() -> Vec<Value> {
    let event = SettingsChanged::new(
        &ACCOUNT,
        9,
        at(NOW),
        SettingsChange::Scheduled,
        NOW + 3_600,
        backtested(),
    );
    let settings_changed: [(&str, u8, &[u8]); 3] = [
        (
            "SettingsChanged version 2 with three more bytes",
            2,
            &[0xAA, 0xBB, 0xCC],
        ),
        ("SettingsChanged version 2, as long as version 1", 2, &[]),
        ("SettingsChanged version 255 with one more byte", 255, &[0]),
    ];
    let settings_changed = settings_changed.into_iter().map(|(case, version, rest)| {
        let mut newer = event;
        newer.header.version = version;
        json!({
            "case": case,
            "data": hex(&[data(&newer).as_slice(), rest].concat()),
            "event": settings_changed_json(&newer, rest),
        })
    });
    let mut opened = VenueOpened::new(&ACCOUNT, 2, at(NOW), VenueKind::Phoenix, false);
    opened.header.version = 2;
    let rest = [0x01, 0x02];
    let venue_opened = json!({
        "case": "VenueOpened version 2 with two more bytes",
        "data": hex(&[data(&opened).as_slice(), &rest].concat()),
        "event": venue_opened_json(&opened, &rest),
    });
    let mut moved = repaid();
    moved.header.version = 2;
    let rest = [0xF0];
    let funds_moved = json!({
        "case": "FundsMoved version 2 with one more byte",
        "data": hex(&[data(&moved).as_slice(), &rest].concat()),
        "event": funds_moved_json(&moved, &rest),
    });
    let mut sent = reduced();
    sent.header.version = 2;
    let rest = [0x0A, 0x0B, 0x0C, 0x0D];
    let order_sent = json!({
        "case": "OrderSent version 2 with four more bytes",
        "data": hex(&[data(&sent).as_slice(), &rest].concat()),
        "event": order_sent_json(&sent, &rest),
    });
    let mut protection = topped_up();
    protection.header.version = 2;
    let rest = [0xA1, 0xA2];
    let protected = json!({
        "case": "Protected version 2 with two more bytes",
        "data": hex(&[data(&protection).as_slice(), &rest].concat()),
        "event": protected_json(&protection, &rest),
    });
    let mut finished =
        WithdrawalFinished::new(&ACCOUNT, 3, at(NOW), &KEEPER, 0x42, [25_000_000; 3]);
    finished.header.version = 2;
    let rest = [0xB1];
    let withdrawal_finished = json!({
        "case": "WithdrawalFinished version 2 with one more byte",
        "data": hex(&[data(&finished).as_slice(), &rest].concat()),
        "event": withdrawal_finished_json(&finished, &rest),
    });
    let mut unpaid = missed();
    unpaid.header.version = 2;
    let rest = [0xC1, 0xC2, 0xC3];
    let withdrawal_unpaid = json!({
        "case": "WithdrawalUnpaid version 2 with three more bytes",
        "data": hex(&[data(&unpaid).as_slice(), &rest].concat()),
        "event": withdrawal_unpaid_json(&unpaid, &rest),
    });
    settings_changed
        .chain([
            venue_opened,
            funds_moved,
            order_sent,
            protected,
            withdrawal_finished,
            withdrawal_unpaid,
        ])
        .collect()
}

/// A repayment of 1 USDC.
fn repaid() -> FundsMoved {
    FundsMoved::new(
        &ACCOUNT,
        2,
        at(NOW),
        &Moved {
            operation: FundsOperation::Repay,
            mint: USDC_MINT,
            amount: 1_000_000,
            queued: false,
            health: Health::NONE,
        },
    )
}

/// Events of a type the reader does not know: the discriminator, the version and every byte
/// after the tag.
fn unknown() -> Vec<Value> {
    let discriminator = sha256_prefix("event:NotYetDefined");
    [
        (
            "an event type defined later",
            1,
            (0..40).collect::<Vec<u8>>(),
        ),
        (
            "an event type defined later, with nothing after its version",
            3,
            Vec::new(),
        ),
    ]
    .iter()
    .map(|(case, version, body)| {
        let event = [&discriminator[..], &[*version], body].concat();
        json!({
            "case": case,
            "data": hex(&[&events::TAG[..], &event].concat()),
            "unknown": {
                "discriminator": hex(&discriminator),
                "version": version,
                "bytes": hex(&event),
            },
        })
    })
    .collect()
}

/// Data that is not an event, or not a well-formed one: a reader rejects all of it.
fn rejected() -> Vec<Value> {
    let event = SettingsChanged::new(
        &ACCOUNT,
        1,
        at(NOW),
        SettingsChange::Created,
        NOW,
        backtested(),
    );
    let full = data(&event);
    let mut wrong_tag = full.clone();
    wrong_tag[7] ^= 1;
    let mut version_zero = event;
    version_zero.header.version = 0;
    let mut newer_but_short = event;
    newer_but_short.header.version = 2;
    let update_settings = [&[0x10][..], bytemuck::bytes_of(&backtested())].concat();
    let opened = data(&VenueOpened::new(
        &ACCOUNT,
        2,
        at(NOW),
        VenueKind::Kamino,
        false,
    ));
    let mut reopened_two = VenueOpened::new(&ACCOUNT, 2, at(NOW), VenueKind::Kamino, true);
    reopened_two.reopened = 2;
    let moved = data(&repaid());
    let mut queued_two = repaid();
    queued_two.queued = 2;
    let sent = data(&reduced());
    let cases: [(&str, Vec<u8>); 18] = [
        ("nothing", Vec::new()),
        ("an instruction to the program", update_settings),
        ("the first byte of the tag", events::TAG[..1].to_vec()),
        ("the tag with its last byte changed", wrong_tag),
        ("the tag alone", events::TAG.to_vec()),
        (
            "the tag and a discriminator without a version",
            full[..16].to_vec(),
        ),
        (
            "SettingsChanged version 1 one byte short",
            full[..full.len() - 1].to_vec(),
        ),
        (
            "SettingsChanged version 1 with one byte more",
            [&full[..], &[0]].concat(),
        ),
        (
            "SettingsChanged version 0, which never existed",
            data(&version_zero),
        ),
        (
            "SettingsChanged version 2 shorter than version 1",
            data(&newer_but_short)[..full.len() - 1].to_vec(),
        ),
        (
            "VenueOpened version 1 one byte short",
            opened[..opened.len() - 1].to_vec(),
        ),
        (
            "VenueOpened version 1 with one byte more",
            [&opened[..], &[0]].concat(),
        ),
        (
            "VenueOpened with a reopened flag other than 0 or 1",
            data(&reopened_two),
        ),
        (
            "FundsMoved version 1 one byte short",
            moved[..moved.len() - 1].to_vec(),
        ),
        (
            "FundsMoved version 1 with one byte more",
            [&moved[..], &[0]].concat(),
        ),
        (
            "FundsMoved with a queued flag other than 0 or 1",
            data(&queued_two),
        ),
        (
            "OrderSent version 1 one byte short",
            sent[..sent.len() - 1].to_vec(),
        ),
        (
            "OrderSent version 1 with one byte more",
            [&sent[..], &[0]].concat(),
        ),
    ];
    cases
        .into_iter()
        .chain(rejected_autopilot_events())
        .map(|(case, bytes)| json!({ "case": case, "data": hex(&bytes) }))
        .collect()
}

/// The autopilot's events, not well-formed.
fn rejected_autopilot_events() -> [(&'static str, Vec<u8>); 7] {
    let protection = data(&topped_up());
    let mut queued_three = topped_up();
    queued_three.queued = 3;
    let finished = data(&WithdrawalFinished::new(
        &ACCOUNT,
        3,
        at(NOW),
        &KEEPER,
        0x42,
        [25_000_000; 3],
    ));
    let unpaid = data(&missed());
    [
        (
            "Protected version 1 one byte short",
            protection[..protection.len() - 1].to_vec(),
        ),
        (
            "Protected version 1 with one byte more",
            [&protection[..], &[0]].concat(),
        ),
        (
            "Protected with a queued flag other than 0 or 1",
            data(&queued_three),
        ),
        (
            "WithdrawalFinished version 1 one byte short",
            finished[..finished.len() - 1].to_vec(),
        ),
        (
            "WithdrawalFinished version 1 with one byte more",
            [&finished[..], &[0]].concat(),
        ),
        (
            "WithdrawalUnpaid version 1 one byte short",
            unpaid[..unpaid.len() - 1].to_vec(),
        ),
        (
            "WithdrawalUnpaid version 1 with one byte more",
            [&unpaid[..], &[0]].concat(),
        ),
    ]
}

/// The instruction data that emits `event`, as the program builds it.
fn data<E: Event>(event: &E) -> Vec<u8> {
    let (buffer, len) = events::data(event);
    let data = buffer[..len].to_vec();
    assert_eq!(
        data,
        [&events::TAG[..], bytemuck::bytes_of(event)].concat(),
        "the data is the tag and the event"
    );
    data
}

/// What a reader decodes `event` to. `rest` are the bytes after the fields it knows.
fn settings_changed_json(event: &SettingsChanged, rest: &[u8]) -> Value {
    decoded::<SettingsChanged>(
        &event.header,
        json!({
            "change": variant("SettingsChange", event.change),
            "effectiveAt": event.effective_at.get().to_string(),
            "settings": json::settings(&event.settings),
        }),
        rest,
    )
}

/// What a reader decodes `event` to. `rest` are the bytes after the fields it knows.
fn venue_opened_json(event: &VenueOpened, rest: &[u8]) -> Value {
    decoded::<VenueOpened>(
        &event.header,
        json!({
            "venue": variant("VenueKind", event.venue),
            "reopened": flag(event.reopened),
        }),
        rest,
    )
}

/// What a reader decodes `event` to. `rest` are the bytes after the fields it knows.
fn funds_moved_json(event: &FundsMoved, rest: &[u8]) -> Value {
    decoded::<FundsMoved>(
        &event.header,
        json!({
            "operation": variant("FundsOperation", event.operation),
            "mint": key(&event.mint),
            "amount": event.amount.get().to_string(),
            "queued": flag(event.queued),
            "health": health_json(&event.health),
        }),
        rest,
    )
}

/// What a reader decodes `event` to. `rest` are the bytes after the fields it knows. It
/// decodes the order's fields whatever the action: a cancellation's are zero.
fn order_sent_json(event: &OrderSent, rest: &[u8]) -> Value {
    decoded::<OrderSent>(
        &event.header,
        json!({
            "action": variant("OrderAction", event.action),
            "assetId": event.asset_id.get(),
            "side": variant("OrderSide", event.side),
            "baseLots": event.base_lots.get().to_string(),
            "priceLimit": event.price_limit.get().to_string(),
            "health": health_json(&event.health),
        }),
        rest,
    )
}

/// What a reader decodes `event` to. `rest` are the bytes after the fields it knows. The
/// remedy stays the number of its instruction's tag.
fn protected_json(event: &Protected, rest: &[u8]) -> Value {
    decoded::<Protected>(
        &event.header,
        json!({
            "remedy": event.remedy,
            "caller": key(&event.caller),
            "amount": event.amount.get().to_string(),
            "fractionBps": event.fraction_bps.get(),
            "queued": flag(event.queued),
            "before": decision_health_json(&event.before),
            "after": decision_health_json(&event.after),
        }),
        rest,
    )
}

/// What a reader decodes `event` to. `rest` are the bytes after the fields it knows.
fn withdrawal_finished_json(event: &WithdrawalFinished, rest: &[u8]) -> Value {
    decoded::<WithdrawalFinished>(
        &event.header,
        json!({
            "caller": key(&event.caller),
            "remedy": event.remedy,
            "requested": event.requested.get().to_string(),
            "unwrapped": event.unwrapped.get().to_string(),
            "repaid": event.repaid.get().to_string(),
        }),
        rest,
    )
}

/// What a reader decodes `event` to. `rest` are the bytes after the fields it knows.
fn withdrawal_unpaid_json(event: &WithdrawalUnpaid, rest: &[u8]) -> Value {
    decoded::<WithdrawalUnpaid>(
        &event.header,
        json!({
            "caller": key(&event.caller),
            "remedy": event.remedy,
            "requested": event.requested.get().to_string(),
            "clearableFrom": event.clearable_from.get().to_string(),
        }),
        rest,
    )
}

/// What a reader decodes `health` to: its kind, and both of its fields, whatever the kind. The
/// one the kind does not name is zero.
fn health_json(health: &Health) -> Value {
    json!({
        "kind": variant("HealthKind", health.kind),
        "lending": lending_json(&health.lending),
        "trading": trading_json(&health.trading),
    })
}

/// What a reader decodes both venues' health for a decision to.
pub(crate) fn decision_health_json(health: &DecisionHealth) -> Value {
    json!({
        "lending": lending_json(&health.lending),
        "trading": trading_json(&health.trading),
    })
}

fn lending_json(lending: &LendingHealthData) -> Value {
    json!({
        "collateral": lending.collateral.get().to_string(),
        "debt": lending.debt.get().to_string(),
        "allowedDebt": lending.allowed_debt.get().to_string(),
        "liquidationDebt": lending.liquidation_debt.get().to_string(),
    })
}

fn trading_json(trading: &TradingHealthData) -> Value {
    json!({
        "equity": trading.equity.get().to_string(),
        "maintenance": trading.maintenance.get().to_string(),
        "initial": trading.initial.get().to_string(),
        "notional": trading.notional.get().to_string(),
        "withdrawable": trading.withdrawable.get().to_string(),
    })
}

/// An event of type `E` as a reader decodes it: its name, its header, `fields`, and `rest`,
/// the bytes after the fields it knows, if there are any or the version is not the one it
/// knows.
fn decoded<E: Event>(header: &Header, fields: Value, rest: &[u8]) -> Value {
    assert_eq!(header.discriminator, E::DISCRIMINATOR);
    let mut value = json!({
        "name": E::NAME,
        "version": header.version,
        "account": key(&header.account),
        "seq": header.seq.get().to_string(),
        "slot": header.slot.get().to_string(),
        "unixTimestamp": header.unix_timestamp.get().to_string(),
    });
    let (Value::Object(value_fields), Value::Object(fields)) = (&mut value, fields) else {
        unreachable!("both are objects");
    };
    value_fields.extend(fields);
    if !rest.is_empty() || header.version != E::VERSION {
        value["rest"] = json!(hex(rest));
    }
    value
}

/// What a reader decodes `value` of the enumeration `name` to: the name of the program's
/// variant in `camelCase`, or the value itself if the program defines none.
fn variant(name: &str, value: u8) -> Value {
    SOURCE
        .variants(name)
        .iter()
        .find(|variant| variant.value == u64::from(value))
        .map_or_else(
            || json!(value),
            |variant| {
                let mut chars = variant.name.chars();
                let first = chars.next().unwrap().to_ascii_lowercase();
                json!(format!("{first}{}", chars.as_str()))
            },
        )
}

/// What a reader decodes a flag byte to. It refuses any value other than 0 or 1.
fn flag(value: u8) -> bool {
    match value {
        0 => false,
        1 => true,
        other => panic!("a reader refuses a flag of {other}"),
    }
}

fn sha256_prefix(text: &str) -> [u8; 8] {
    Sha256::digest(text.as_bytes())[..8].try_into().unwrap()
}

// Reference ---------------------------------------------------------------------------------

/// `docs/reference/events.md`.
pub(crate) fn reference() -> String {
    let places = |name: &str| crate::place(name, "events.md");
    let mut text = markdown::title("Events");
    writeln!(
        text,
        "\n{}",
        markdown::block(SOURCE.module("events.rs"), &places)
    )
    .unwrap();
    assert_eq!(
        SOURCE.constant("AUTHORITY_BUMP"),
        u64::from(events::AUTHORITY_BUMP)
    );
    text.push_str(&markdown::constants(
        "##",
        [
            ("TAG", markdown::bytes(&events::TAG)),
            ("AUTHORITY", format!("`{}`", key(&events::AUTHORITY))),
            (
                "AUTHORITY_SEED",
                format!("`\"{}\"`", String::from_utf8_lossy(events::AUTHORITY_SEED)),
            ),
            ("AUTHORITY_BUMP", events::AUTHORITY_BUMP.to_string()),
        ],
        &places,
    ));
    text.push_str(&event::<SettingsChanged>(&["SettingsChange"], &places));
    text.push_str(&event::<VenueOpened>(&["VenueKind"], &places));
    text.push_str(&event::<FundsMoved>(
        &["FundsOperation", "HealthKind"],
        &places,
    ));
    text.push_str(&event::<OrderSent>(&["OrderAction", "OrderSide"], &places));
    text.push_str(&event::<Protected>(&[], &places));
    text.push_str(&event::<WithdrawalFinished>(&[], &places));
    text.push_str(&event::<WithdrawalUnpaid>(&[], &places));
    text
}

/// The section of event `E`: what it is, its bytes after the tag, and the values of
/// `enumerations`, the ones its fields hold.
fn event<E: Event>(enumerations: &[&str], places: Places<'_>) -> String {
    let tag = Field {
        path: "tag".to_owned(),
        offset: 0,
        size: events::TAG.len(),
        ty: FieldType::Bytes,
        doc: "[`TAG`].".to_owned(),
    };
    let mut fields = vec![tag];
    fields.extend(
        SOURCE
            .layout(E::NAME, size_of::<E>())
            .into_iter()
            .map(|field| Field {
                offset: field.offset + events::TAG.len(),
                ..field
            }),
    );
    let mut text = format!(
        "\n## `{}`\n\n{}\n\n- **Discriminator:** {}, the first eight bytes of \
         sha256(\"event:{}\").\n- **Version:** {}.\n- **Size:** {} bytes with the tag.\n\n{}",
        E::NAME,
        markdown::block(SOURCE.doc(E::NAME), places),
        markdown::bytes(&E::DISCRIMINATOR),
        E::NAME,
        E::VERSION,
        events::TAG.len() + size_of::<E>(),
        markdown::layout(&fields, 0, places),
    );
    for name in enumerations {
        text.push_str(&markdown::enumeration(name, places));
    }
    text
}
