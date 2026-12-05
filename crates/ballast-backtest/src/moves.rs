//! The largest price moves within a given number of minutes: what an account must
//! survive between two checks of the autopilot.

use std::collections::VecDeque;

use ballast_math::Bps;

use crate::num::{add, div, mul, ratio_bps, sub, wide};
use crate::{Asset, Bar, Error, PerAsset};

/// A price move from one minute's close to the most extreme price within the next
/// minutes.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Move {
    /// Unix time of the minute whose close the move starts from.
    pub start: i64,
    /// The move as a share of the starting price, in basis points: positive for a
    /// rise, negative for a fall.
    pub bps: i64,
}

/// The largest rise and the largest fall of a price.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Extremes {
    /// From a close to the highest high within the horizon.
    pub rise: Move,
    /// From a close to the lowest low within the horizon.
    pub fall: Move,
}

/// One minute of a price series in fixed point: an asset, or a basket.
#[derive(Clone, Copy, Debug)]
struct Point {
    time: i64,
    high: i128,
    low: i128,
    close: i128,
}

/// A basket index starts at this value.
const BASE: i128 = 1_000_000_000_000;

/// The largest rise and fall of `asset` from any minute's close to the extreme price
/// within the next `minutes` minutes.
///
/// # Errors
/// [`Error::Overflow`] on extreme values or prices that are not positive.
pub fn extremes(bars: &[Bar], asset: Asset, minutes: usize) -> Result<Extremes, Error> {
    let points: Vec<Point> = bars
        .iter()
        .map(|bar| Point {
            time: bar.time,
            high: wide(*bar.high.get(asset)),
            low: wide(*bar.low.get(asset)),
            close: wide(*bar.close.get(asset)),
        })
        .collect();
    of_points(&points, minutes)
}

/// The same for a basket holding `weights` of its value in SOL, ETH and BTC, such as
/// the hedge, which shorts the crypto JLP holds ([`crate::Basket::JLP_WEIGHTS`]). The weights
/// need not add up to 100%: they are shares of their sum.
///
/// The basket is rebalanced to its weights every minute, so its move within a minute is
/// the weighted move of its assets, each from its previous close to the minute's high
/// (or low) at the same time. Within an hour or a day this differs little from fixed
/// amounts of each asset.
///
/// # Errors
/// [`Error::Overflow`] on extreme values, prices that are not positive or weights
/// that add up to zero.
pub fn basket_extremes(
    bars: &[Bar],
    weights: &PerAsset<Bps>,
    minutes: usize,
) -> Result<Extremes, Error> {
    of_points(&basket(bars, weights)?, minutes)
}

/// The basket as an index starting at [`BASE`].
fn basket(bars: &[Bar], weights: &PerAsset<Bps>) -> Result<Vec<Point>, Error> {
    let total = Asset::ALL.iter().try_fold(0, |sum, &asset| {
        add(sum, i128::from(weights.get(asset).get()))
    })?;
    let mut points = Vec::with_capacity(bars.len());
    let mut previous: Option<(&Bar, i128)> = None;
    for bar in bars {
        let (before, base) = previous.unwrap_or((bar, BASE));
        // The index at `prices`: the base times the weighted ratio of each price to its
        // previous close.
        let at = |prices: &crate::Prices| -> Result<i128, Error> {
            let mut weighted = 0;
            for asset in Asset::ALL {
                let ratio = div(
                    mul(wide(*prices.get(asset)), BASE)?,
                    wide(*before.close.get(asset)),
                    ballast_math::Rounding::Down,
                )?;
                weighted = add(weighted, mul(ratio, i128::from(weights.get(asset).get()))?)?;
            }
            div(
                mul(base, div(weighted, total, ballast_math::Rounding::Down)?)?,
                BASE,
                ballast_math::Rounding::Down,
            )
        };
        let point = Point {
            time: bar.time,
            high: at(&bar.high)?,
            low: at(&bar.low)?,
            close: at(&bar.close)?,
        };
        previous = Some((bar, point.close));
        points.push(point);
    }
    Ok(points)
}

fn of_points(points: &[Point], minutes: usize) -> Result<Extremes, Error> {
    let rise = largest(points, minutes, |p| p.high)?;
    // A fall is a rise of the negated price: the deque logic is shared.
    let fall = largest(points, minutes, |p| p.low.saturating_neg())?;
    Ok(Extremes {
        rise,
        fall: Move {
            start: fall.start,
            bps: fall.bps.saturating_neg(),
        },
    })
}

/// The largest `|extreme / close − 1|` over windows `(t, t + minutes]`, where
/// `extreme` is the maximum of `key` (highs, or negated lows) in the window. Uses a
/// monotonic deque, so it takes one pass.
fn largest(points: &[Point], minutes: usize, key: impl Fn(&Point) -> i128) -> Result<Move, Error> {
    let mut best = Move::default();
    // Indices of the window's candidates, their keys decreasing from front to back.
    let mut deque: VecDeque<usize> = VecDeque::new();
    let mut pushed = 0;
    let at = |i: usize| points.get(i).ok_or(Error::Overflow);
    for (start, point) in points.iter().enumerate() {
        let last = start
            .saturating_add(minutes)
            .min(points.len().saturating_sub(1));
        while pushed < last {
            pushed = pushed.saturating_add(1);
            let next = key(at(pushed)?);
            while deque
                .back()
                .is_some_and(|&b| points.get(b).is_some_and(|p| key(p) <= next))
            {
                deque.pop_back();
            }
            deque.push_back(pushed);
        }
        while deque.front().is_some_and(|&f| f <= start) {
            deque.pop_front();
        }
        let Some(&peak) = deque.front() else { continue };
        let extreme = key(at(peak)?).checked_abs().ok_or(Error::Overflow)?;
        let change = sub(ratio_bps(extreme, point.close)?, 10_000)?;
        let change = i64::try_from(change.checked_abs().ok_or(Error::Overflow)?)
            .map_err(|_| Error::Overflow)?;
        if change > best.bps {
            best = Move {
                start: point.time,
                bps: change,
            };
        }
    }
    Ok(best)
}

#[cfg(test)]
#[allow(clippy::arithmetic_side_effects)]
mod tests {
    use super::*;
    use crate::Prices;
    use ballast_math::Usd;

    fn bar(minute: i64, sol_low: i64, sol_close: i64, sol_high: i64) -> Bar {
        let at = |sol: i64| -> Prices {
            PerAsset {
                sol: Usd::from_micros(sol * 1_000_000),
                eth: Usd::from_micros(2_000_000_000),
                btc: Usd::from_micros(50_000_000_000),
            }
        };
        Bar {
            time: minute * 60,
            high: at(sol_high),
            low: at(sol_low),
            close: at(sol_close),
        }
    }

    #[test]
    fn moves_run_from_a_close_to_the_extreme_within_the_horizon() {
        let bars = [
            bar(0, 99, 100, 101),
            bar(1, 100, 101, 104),
            bar(2, 96, 97, 101),
            bar(3, 97, 98, 110),
            bar(4, 90, 95, 99),
        ];
        // One minute: 98 → 90 is the largest fall, 97 → 110 the largest rise.
        let one = extremes(&bars, Asset::Sol, 1).unwrap();
        assert_eq!(
            one.rise,
            Move {
                start: 120,
                bps: 1_340
            }
        );
        assert_eq!(
            one.fall,
            Move {
                start: 180,
                bps: -817
            }
        );
        // Three minutes: 100 → 110 versus 97 → 110.
        let three = extremes(&bars, Asset::Sol, 3).unwrap();
        assert_eq!(
            three.rise,
            Move {
                start: 120,
                bps: 1_340
            }
        );
        assert_eq!(
            three.fall,
            Move {
                start: 60,
                bps: -1_090
            }
        );
        // Nothing moved: no move.
        let flat = [bar(0, 100, 100, 100), bar(1, 100, 100, 100)];
        assert_eq!(extremes(&flat, Asset::Sol, 5).unwrap(), Extremes::default());
        assert_eq!(extremes(&[], Asset::Sol, 5).unwrap(), Extremes::default());
    }

    #[test]
    fn a_basket_moves_by_the_weighted_moves_of_its_assets() {
        let bars = [
            bar(0, 99, 100, 101),
            bar(1, 100, 101, 104),
            bar(2, 96, 97, 101),
            bar(3, 97, 98, 110),
            bar(4, 90, 95, 99),
        ];
        let weights = |sol, eth| PerAsset {
            sol: Bps::new(sol),
            eth: Bps::new(eth),
            btc: Bps::ZERO,
        };
        // All in SOL: the basket is SOL.
        for minutes in [1, 3] {
            assert_eq!(
                basket_extremes(&bars, &weights(1, 0), minutes).unwrap(),
                extremes(&bars, Asset::Sol, minutes).unwrap()
            );
        }
        // Half in SOL, half in ETH, which does not move: half of SOL's move within a
        // minute (97 → 110 is +13.4%, 98 → 90 is −8.2%).
        let half = basket_extremes(&bars, &weights(5_000, 5_000), 1).unwrap();
        assert_eq!(
            half.rise,
            Move {
                start: 120,
                bps: 670
            }
        );
        assert_eq!(
            half.fall,
            Move {
                start: 180,
                bps: -409
            }
        );
        // Weights that add up to nothing describe no basket.
        assert!(basket_extremes(&bars, &weights(0, 0), 1).is_err());
    }
}
