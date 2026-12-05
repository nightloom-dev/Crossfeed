//! What Phoenix's fills cost the autopilot (threat model T-27). `reduce_trading` sends
//! reduce-only orders, immediate or cancel, each limited to Hawkeye's index price worsened by
//! the settings' slippage. This measures where Phoenix fills one, on the fork's book: the
//! market makers' quotes, which follow the price as on mainnet.
//!
//! The trader's position carries the quote lots its trades moved at the position's entry
//! price (`virtual_quote_lot_position`). Closing part of it moves that share of them, and
//! settles the difference from the fill price, the realized profit or loss, into the
//! collateral with Phoenix's fees. So what a reduction paid, fees included, is what left the
//! position's quote lots and the collateral together. With one position the collateral's
//! change is that position's alone.

use ballast_math::Bps;
use ballast_program::instruction::Tag;
use ballast_program::venues::phoenix::reduce::price_limit;
use ballast_program::venues::trading::OrderSide;

use crate::account::settings;
use crate::autopilot::{CLOSE_TO_THE_CAP, RALLY, keeper, protection, set_up, uncross};
use crate::client::Places;

/// A ratio's unit: basis points.
const BPS: i64 = 10_000;

/// A rally at the borrow cap with a short of SOL alone: the rule reduces it, and Phoenix fills
/// the buy near the mark price, its fee included, far inside the order's limit.
///
/// Threat: T-27.
#[test]
#[ignore = "needs the mainnet snapshot and the SBF build: make fork-test"]
fn a_reduction_fills_near_the_mark_well_inside_its_limit() {
    let mut ballast = set_up("fills: SOL alone", &CLOSE_TO_THE_CAP);
    let keeper = keeper();
    let trader = ballast.trader();
    ballast.fork.phoenix().scale_mark_prices(RALLY).unwrap();
    uncross(&mut ballast);

    let market = ballast.fork.phoenix().market("SOL").unwrap();
    let mark = ballast.fork.phoenix().mark_price("SOL").unwrap().ticks;
    let index = ballast
        .fork
        .phoenix()
        .bbo(&market)
        .unwrap()
        .index_price_ticks;
    let limit = price_limit(
        OrderSide::Buy,
        index,
        Bps::new(settings().max_slippage.get()),
    );
    let read = |ballast: &mut crate::account::Ballast| {
        let phoenix = ballast.fork.phoenix();
        (
            phoenix.position(&trader, "SOL").unwrap(),
            phoenix.position_quote(&trader, "SOL").unwrap(),
            phoenix.collateral(&trader).unwrap(),
        )
    };
    let (base_before, quote_before, collateral_before) = read(&mut ballast);

    let receipt = ballast
        .send_as(&keeper, Tag::ReduceTrading, &Places::new())
        .unwrap();
    let (orders, protected) = protection(&ballast, &receipt);
    assert_eq!(protected.remedy, Tag::ReduceTrading as u8);
    let [order] = orders.as_slice() else {
        panic!("expected one order: {orders:#?}");
    };
    assert_eq!(order.price_limit.get(), limit);

    let (base_after, quote_after, collateral_after) = read(&mut ballast);
    let bought = base_after - base_before;
    assert!(
        bought > 0 && base_after <= 0,
        "{base_before} → {base_after}"
    );
    let paid = (quote_before - quote_after) + (collateral_before - collateral_after);
    let lots_per_tick = i64::try_from(market.tick_size).unwrap();
    let at_mark = bought * i64::try_from(mark).unwrap() * lots_per_tick;
    let at_limit = bought * i64::try_from(limit).unwrap() * lots_per_tick;
    let over_mark_bps = (paid - at_mark) * BPS / at_mark;
    println!(
        "SOL: {bought} base lots bought for {paid} quote lots, fees included: {over_mark_bps} bps \
         over the mark {mark}; the limit {limit} is {} bps over the index {index}",
        (i64::try_from(limit).unwrap() - i64::try_from(index).unwrap()) * BPS
            / i64::try_from(index).unwrap()
    );
    assert!(paid <= at_limit, "{paid} > {at_limit}");
    assert!(
        (0..=50).contains(&over_mark_bps),
        "{over_mark_bps} bps over the mark"
    );
}
