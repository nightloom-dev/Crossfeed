//! What an account earned while it was held, by where it came from: the change in its
//! value at the models' prices, and the income the models leave out
//! (`docs/research/yield-backtest.md`).
//!
//! Interest is counted hour by hour on the run's balances, at the rates Kamino gave at
//! the end of the day before, and never added to them: the run's debt does not grow
//! with its interest, nor its collateral with its yield. Funding is counted at every
//! payment of Binance's perpetuals, on the positions the account held at that moment.

use ballast_math::{Rounding, Usd};

use crate::engine::Snapshot;
use crate::num::{NANO, add, div, mul, sub, usd, usd_add, wide};
use crate::rates::{BILLION, DAY, Funding, HOUR, Ppb, Rates, ReserveDay, YEAR};
use crate::strategies::Collateral;
use crate::{Asset, Basket, Error};

/// What a held account made, by where it came from.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Income {
    /// The change in the account's net value at the models' prices, before what
    /// reductions cost: what the positions did not hedge, or what a trading account's
    /// positions made or lost.
    pub prices: Usd,
    /// The collateral's own yield: its price on Kamino against the model's basket. For
    /// JLP, the pool's fees and its traders' losses, and the difference between its
    /// weights and the model's fixed ones; for JitoSOL, staking. Nothing for USDC.
    pub collateral: Usd,
    /// Kamino's interest on the collateral.
    pub supply: Usd,
    /// Funding on the positions at Binance's rates, positive when they received it.
    pub funding: Usd,
    /// The part of [`Self::funding`] at Binance's interest rate ([`Funding::baseline`]),
    /// which Phoenix may not pay.
    pub funding_baseline: Usd,
    /// Kamino's interest on the debt: negative.
    pub borrow: Usd,
    /// What the account paid for reductions: negative.
    pub costs: Usd,
}

impl Income {
    /// What the account made in all: the change in its net value and the income the
    /// models leave out.
    ///
    /// # Errors
    /// [`Error::Overflow`] on extreme values.
    pub fn total(&self) -> Result<Usd, Error> {
        [
            self.collateral,
            self.supply,
            self.funding,
            self.borrow,
            self.costs,
        ]
        .into_iter()
        .try_fold(self.prices, usd_add)
    }
}

/// What an account earned between its first and last snapshot. The run must have
/// recorded them ([`crate::engine::Record::SNAPSHOTS`]) over whole days from a midnight
/// UTC, its collateral valued through `basket`.
///
/// # Errors
/// [`Error::Rates`] if the snapshots do not span whole days from a midnight, or a rate
/// or a snapshot is missing for them; [`Error::Overflow`] on extreme values.
pub fn earn(
    snapshots: &[Snapshot],
    collateral: Collateral,
    basket: &Basket,
    rates: &Rates,
) -> Result<Income, Error> {
    let (Some(first), Some(last)) = (snapshots.first(), snapshots.last()) else {
        return Err(Error::Rates("no snapshots of the account".to_owned()));
    };
    if first.time.rem_euclid(DAY) != 0 || last.time.rem_euclid(DAY) != 0 || last.time <= first.time
    {
        return Err(Error::Rates(format!(
            "the snapshots from {} to {} are not whole days from a midnight",
            first.time, last.time
        )));
    }
    let (held, lent) = collateral.reserves();
    let (mut supply, mut borrow) = (0_i128, 0_i128);
    for pair in snapshots.windows(2) {
        let [at, next] = pair else { continue };
        let seconds = next.time.checked_sub(at.time).ok_or(Error::Overflow)?;
        let value = at
            .collateral
            .value(basket.price(&at.prices)?, Rounding::Down)?;
        supply = add(
            supply,
            over(wide(value), rates.day_at(held, at.time)?.supply, seconds)?,
        )?;
        borrow = add(
            borrow,
            over(
                sub(0, wide(at.debt))?,
                rates.day_at(lent, at.time)?.borrow,
                seconds,
            )?,
        )?;
    }
    let (funding, baseline) = funding(snapshots, rates)?;
    let own = if collateral.has_own_yield() {
        own_yield(snapshots, basket, rates.reserve(held)?)?
    } else {
        0
    };
    let cost = sub(wide(last.cost), wide(first.cost))?;
    Ok(Income {
        prices: usd(add(sub(wide(last.value), wide(first.value))?, cost)?)?,
        collateral: usd(own)?,
        supply: usd(supply)?,
        funding: usd(funding)?,
        funding_baseline: usd(baseline)?,
        borrow: usd(borrow)?,
        costs: usd(sub(0, cost)?)?,
    })
}

/// `amount × rate × seconds`, the rate a year in billionths, rounded down: a cost, a
/// negative amount, rounds up.
fn over(amount: i128, rate: Ppb, seconds: i64) -> Result<i128, Error> {
    div(
        mul(mul(amount, i128::from(rate.get()))?, i128::from(seconds))?,
        mul(BILLION, i128::from(YEAR))?,
        Rounding::Down,
    )
}

/// What a position of `notional` (negative if short) receives at `rate`: shorts
/// receive a positive rate. Rounded down.
fn paid(notional: i128, rate: Ppb) -> Result<i128, Error> {
    div(
        mul(sub(0, notional)?, i128::from(rate.get()))?,
        BILLION,
        Rounding::Down,
    )
}

/// The funding the positions received at every payment after the first snapshot and
/// up to the last, and the part of it at Binance's interest rate.
fn funding(snapshots: &[Snapshot], rates: &Rates) -> Result<(i128, i128), Error> {
    let (Some(first), Some(last)) = (snapshots.first(), snapshots.last()) else {
        return Ok((0, 0));
    };
    let (mut all, mut baseline) = (0_i128, 0_i128);
    for asset in Asset::ALL {
        let payments = rates.funding(asset);
        covers(payments, first.time, last.time, asset)?;
        for payment in payments
            .iter()
            .filter(|p| p.time > first.time && p.time <= last.time)
        {
            let notional = wide(*at_or_before(snapshots, payment.time)?.notional.get(asset));
            all = add(all, paid(notional, payment.rate)?)?;
            baseline = add(baseline, paid(notional, payment.baseline())?)?;
        }
    }
    Ok((all, baseline))
}

/// An error unless `payments`, which follow one another without a gap, hold every one
/// made after `from` and up to `until`.
fn covers(payments: &[Funding], from: i64, until: i64, asset: Asset) -> Result<(), Error> {
    let known = match (payments.first(), payments.last()) {
        (Some(head), Some(tail)) => {
            let next = tail
                .time
                .saturating_add(HOUR.saturating_mul(i64::from(tail.hours)));
            head.time <= from && until < next
        }
        _ => false,
    };
    if known {
        Ok(())
    } else {
        Err(Error::Rates(format!(
            "{}'s funding is not known from {from} to {until}",
            asset.symbol()
        )))
    }
}

/// The collateral's yield beyond the model's basket, day by day: the change in Kamino's
/// price of the token, scaled to the basket's price at the first snapshot, less the
/// change in the basket's price, on the tokens held at the day's start.
fn own_yield(snapshots: &[Snapshot], basket: &Basket, days: &[ReserveDay]) -> Result<i128, Error> {
    let (Some(first), Some(last)) = (snapshots.first(), snapshots.last()) else {
        return Ok(0);
    };
    let start = days.partition_point(|day| day.time < first.time);
    let end = days.partition_point(|day| day.time <= last.time);
    let window = days.get(start..end).unwrap_or_default();
    match (window.first(), window.last()) {
        (Some(opening), Some(closing))
            if opening.time == first.time && closing.time == last.time => {}
        _ => {
            return Err(Error::Rates(format!(
                "Kamino's prices of the collateral are missing between {} and {}",
                first.time, last.time
            )));
        }
    }
    let model_start = wide(basket.price(&first.prices)?);
    let real_start = window.first().map_or(0, |day| wide(day.price));
    let mut own = 0_i128;
    for pair in window.windows(2) {
        let [day, next] = pair else { continue };
        let (at, then) = (
            exactly(snapshots, day.time)?,
            exactly(snapshots, next.time)?,
        );
        let model = sub(
            wide(basket.price(&then.prices)?),
            wide(basket.price(&at.prices)?),
        )?;
        let real = sub(wide(next.price), wide(day.price))?;
        // tokens × (real × model_start / real_start − model), in micro-dollars.
        let excess = sub(mul(real, model_start)?, mul(model, real_start)?)?;
        own = add(
            own,
            div(
                mul(at.collateral.nanos(), excess)?,
                mul(real_start, NANO)?,
                Rounding::Down,
            )?,
        )?;
    }
    Ok(own)
}

/// The last snapshot at or before `time`.
fn at_or_before(snapshots: &[Snapshot], time: i64) -> Result<&Snapshot, Error> {
    snapshots
        .partition_point(|s| s.time <= time)
        .checked_sub(1)
        .and_then(|index| snapshots.get(index))
        .ok_or_else(|| Error::Rates(format!("no snapshot of the account by {time}")))
}

/// The snapshot at `time`.
fn exactly(snapshots: &[Snapshot], time: i64) -> Result<&Snapshot, Error> {
    snapshots
        .binary_search_by_key(&time, |s| s.time)
        .ok()
        .and_then(|index| snapshots.get(index))
        .ok_or_else(|| Error::Rates(format!("no snapshot of the account at {time}")))
}

#[cfg(test)]
#[allow(clippy::arithmetic_side_effects)]
mod tests {
    use std::collections::BTreeMap;

    use super::*;
    use crate::rates::{Reserve, ReserveDay};
    use crate::{PerAsset, Prices, Qty};

    fn usd(dollars: i64) -> Usd {
        Usd::from_micros(dollars * 1_000_000)
    }

    fn prices(sol: i64) -> Prices {
        PerAsset {
            sol: usd(sol),
            eth: usd(2_000),
            btc: usd(50_000),
        }
    }

    /// An account short $5,000 of SOL against 100 JitoSOL-like tokens, with $1,000 of debt,
    /// at every hour of `days` days, SOL at `sol` on day `d`.
    fn snapshots(days: i64, sol: impl Fn(i64) -> i64) -> Vec<Snapshot> {
        (0..=days * 24)
            .map(|hour| Snapshot {
                time: hour * HOUR,
                prices: prices(sol(hour / 24)),
                collateral: Qty::from_nanos(100 * NANO),
                debt: usd(1_000),
                notional: PerAsset {
                    sol: usd(-5_000),
                    eth: Usd::ZERO,
                    btc: Usd::ZERO,
                },
                value: usd(9_000),
                cost: Usd::ZERO,
            })
            .collect()
    }

    /// Funding of 0.01% every 8 hours for `days` days.
    fn funding(days: i64) -> PerAsset<Vec<Funding>> {
        PerAsset::from_fn(|_| {
            (0..=days * 3)
                .map(|i| Funding {
                    time: i * 8 * HOUR,
                    hours: 8,
                    rate: Ppb::new(100_000),
                })
                .collect()
        })
    }

    /// Rates of `days` days: borrowing at 10% a year, supplying at 2%, the token's price
    /// on Kamino `price(d)` at the end of day `d − 1`, and `funding`.
    fn rates_with(days: i64, price: impl Fn(i64) -> i64, funding: PerAsset<Vec<Funding>>) -> Rates {
        let history = |borrow: i64, supply: i64| {
            (0..=days)
                .map(|d| ReserveDay {
                    time: d * DAY,
                    borrow: Ppb::new(borrow),
                    supply: Ppb::new(supply),
                    price: usd(price(d)),
                })
                .collect::<Vec<_>>()
        };
        let reserves = BTreeMap::from([
            (Reserve::MainJitoSol, history(0, 20_000_000)),
            (Reserve::MainUsdc, history(100_000_000, 0)),
        ]);
        Rates::new(reserves, funding).unwrap()
    }

    fn rates(days: i64, price: impl Fn(i64) -> i64) -> Rates {
        rates_with(days, price, funding(days))
    }

    fn sol_basket() -> Basket {
        Basket::from_weights(usd(100), &Basket::SOL_ONLY, &prices(100)).unwrap()
    }

    #[test]
    fn interest_and_funding_over_a_flat_year() {
        let days = 365;
        let income = earn(
            &snapshots(days, |_| 100),
            Collateral::JitoSol,
            &sol_basket(),
            &rates(days, |_| 100),
        )
        .unwrap();
        // $1,000 at 10% a year, rounded up hour by hour; $10,000 at 2%.
        assert!((-100_000_000 - 8_760..=-100_000_000).contains(&income.borrow.micros()));
        assert!((200_000_000 - 8_760..=200_000_000).contains(&income.supply.micros()));
        // A short of $5,000 receives 0.01% at 3 × 365 payments: $547.50, all of it the
        // baseline.
        assert_eq!(income.funding, Usd::from_micros(547_500_000));
        assert_eq!(income.funding_baseline, income.funding);
        // Prices did not move, so neither did the value, and Kamino's price did not either.
        assert_eq!(income.prices, Usd::ZERO);
        assert_eq!(income.collateral, Usd::ZERO);
        assert_eq!(
            income.total().unwrap(),
            Usd::from_micros(income.borrow.micros() + income.supply.micros() + 547_500_000)
        );
    }

    #[test]
    fn the_collateral_earns_what_kamino_prices_beyond_the_basket() {
        // SOL flat at $100; Kamino's price of the token rises by a dollar a day from $110,
        // so it gains 1/110 of the basket's $100 a day: 100 tokens × $0.9091 × 10 days.
        let days = 10;
        let income = earn(
            &snapshots(days, |_| 100),
            Collateral::JitoSol,
            &sol_basket(),
            &rates(days, |d| 110 + d),
        )
        .unwrap();
        let expected = 100 * 1_000_000 * 100 * 10 / 110;
        assert!((expected - 10..=expected).contains(&income.collateral.micros()));
        // When SOL moves with Kamino's price, nothing is earned beyond the basket.
        let both = earn(
            &snapshots(days, |d| 100 + d),
            Collateral::JitoSol,
            &sol_basket(),
            &rates(days, |d| 100 + d),
        )
        .unwrap();
        assert!(both.collateral.micros().abs() <= 10);
        // USDC has no yield of its own.
        let usdc = earn(
            &snapshots(days, |_| 100),
            Collateral::Usdc,
            &Basket::USDC,
            &rates(days, |d| 110 + d),
        )
        .unwrap();
        assert_eq!(usdc.collateral, Usd::ZERO);
    }

    #[test]
    fn costs_are_taken_out_of_the_value_change() {
        let mut held = snapshots(1, |_| 100);
        let last = held.last_mut().unwrap();
        last.value = usd(8_900);
        last.cost = usd(30);
        let income = earn(
            &held,
            Collateral::JitoSol,
            &sol_basket(),
            &rates(1, |_| 100),
        )
        .unwrap();
        assert_eq!(income.prices, usd(-70));
        assert_eq!(income.costs, usd(-30));
    }

    #[test]
    fn funding_is_paid_on_the_positions_held_at_each_payment() {
        // Short $5,000 at the payment of 08:00, which it receives, then long $5,000 at
        // those of 16:00 and midnight, which it pays: $0.50 in, $1 out.
        let mut held = snapshots(1, |_| 100);
        for snapshot in held.iter_mut().filter(|s| s.time > 8 * HOUR) {
            snapshot.notional.sol = usd(5_000);
        }
        let income = earn(
            &held,
            Collateral::JitoSol,
            &sol_basket(),
            &rates(1, |_| 100),
        )
        .unwrap();
        assert_eq!(income.funding, Usd::from_micros(-500_000));
        assert_eq!(income.funding_baseline, income.funding);
    }

    #[test]
    fn missing_rates_or_ragged_windows_are_refused() {
        let basket = sol_basket();
        let held = snapshots(2, |_| 100);
        // Rates that end a day early.
        assert!(earn(&held, Collateral::JitoSol, &basket, &rates(1, |_| 100)).is_err());
        // A window that does not end at midnight.
        assert!(
            earn(
                &held[..30],
                Collateral::JitoSol,
                &basket,
                &rates(2, |_| 100)
            )
            .is_err()
        );
        assert!(earn(&[], Collateral::JitoSol, &basket, &rates(2, |_| 100)).is_err());
        // Funding that stops before the window does, or starts after it.
        let short = rates_with(2, |_| 100, funding(1));
        assert!(earn(&held, Collateral::JitoSol, &basket, &short).is_err());
        let mut late = funding(2);
        late.sol.remove(0);
        let late = rates_with(2, |_| 100, late);
        assert!(earn(&held, Collateral::JitoSol, &basket, &late).is_err());
    }
}
