//! Expected effect of an action on a portfolio: the "before → after" preview in the UI
//! and the model the property tests check `decide` against.
//!
//! This is an estimate with conservative rounding (requirements round up, proceeds
//! round down). The program checks real venue state after acting; it does not trust
//! this model.

use crate::MathError;
use crate::decide::Action;
use crate::health::{LendingHealth, Portfolio, TradingHealth};
use crate::settings::Settings;
use crate::units::{BPS_ONE_I, Bps, Divisor, Rounding, Usd, div_round};

/// Applies the expected effect of `action` to `portfolio`.
///
/// # Errors
/// [`MathError::Overflow`] if a value after the action is too large for a [`Usd`];
/// [`MathError::NegativeValue`] if the action is larger than what it moves (for
/// example, repaying more than the debt); [`MathError::InvalidDivisor`] if it sells
/// collateral from a position without any.
pub fn simulate(
    portfolio: &Portfolio,
    action: Action,
    settings: &Settings,
) -> Result<Portfolio, MathError> {
    let (l, t) = (&portfolio.lending, &portfolio.trading);
    let (lending, trading) = match action {
        Action::None | Action::NoRemedy => (*l, *t),
        Action::TopUpTrading { amount } => (
            LendingHealth::new(
                l.collateral(),
                l.debt().checked_add(amount)?,
                l.allowed_debt(),
                l.liquidation_debt(),
            )?,
            TradingHealth::new(
                t.equity().checked_add(amount)?,
                t.maintenance(),
                t.initial(),
                t.notional(),
                t.withdrawable().checked_add(amount)?,
            )?,
        ),
        Action::RepayLending { amount } | Action::ReturnExcess { amount } => (
            LendingHealth::new(
                l.collateral(),
                l.debt().checked_sub(amount)?,
                l.allowed_debt(),
                l.liquidation_debt(),
            )?,
            TradingHealth::new(
                t.equity().checked_sub(amount)?,
                t.maintenance(),
                t.initial(),
                t.notional(),
                t.withdrawable().checked_sub(amount)?,
            )?,
        ),
        Action::ReduceTrading { fraction } => (*l, trading_after_closing(t, fraction, settings)?),
        Action::ReduceLending { collateral } => {
            (lending_after_selling(l, collateral, settings)?, *t)
        }
    };
    Ok(Portfolio { lending, trading })
}

/// The trading account after closing `fraction` of every position at the slippage the
/// settings allow.
fn trading_after_closing(
    t: &TradingHealth,
    fraction: Bps,
    settings: &Settings,
) -> Result<TradingHealth, MathError> {
    // Between −2^32 and 1e4: the share of each position left. Times an amount, it stays
    // below 2^95 in magnitude.
    let keep = BPS_ONE_I.strict_sub(fraction.wide());
    let scale = |v: Usd| {
        Usd::from_wide(div_round(
            v.wide().strict_mul(keep),
            Divisor::BPS,
            Rounding::Up,
        ))
    };
    // Below 2^82, and times the slippage below 2^114.
    let closed = div_round(t.notional().times(fraction), Divisor::BPS, Rounding::Up);
    let cost = div_round(
        closed.strict_mul(settings.max_slippage.wide()),
        Divisor::BPS,
        Rounding::Up,
    );
    let equity = Usd::from_wide(t.equity().wide().strict_sub(cost))?;
    let initial = scale(t.initial())?;
    // Estimate: the venue lets withdraw what exceeds the initial requirement, except
    // margin it keeps locked now, which is assumed to stay locked. Between zero and the
    // equity, so it fits.
    let above_initial = equity.wide().strict_sub(initial.wide()).max(0);
    let withdrawable = above_initial.strict_sub(t.locked().wide()).max(0);
    TradingHealth::new(
        equity,
        scale(t.maintenance())?,
        initial,
        scale(t.notional())?,
        Usd::saturating_from_wide(withdrawable),
    )
}

/// The lending position after selling `sold` of its collateral and repaying debt with
/// the proceeds net of the slippage the settings allow.
fn lending_after_selling(
    l: &LendingHealth,
    sold: Usd,
    settings: &Settings,
) -> Result<LendingHealth, MathError> {
    let sold = sold.wide();
    let coll = Divisor::new(l.collateral().wide()).ok_or(MathError::InvalidDivisor)?;
    // Products of two amounts are below 2^126, and the pro-rata share of a value, over
    // collateral of at least one micro-dollar, is too; one more amount still fits.
    let pro_rata = |v: Usd| div_round(sold.strict_mul(v.wide()), coll, Rounding::Up);
    let less = |v: Usd| Usd::from_wide(v.wide().strict_sub(pro_rata(v)).max(0));
    let keep = BPS_ONE_I.strict_sub(settings.max_slippage.wide());
    let proceeds = div_round(sold.strict_mul(keep), Divisor::BPS, Rounding::Down);
    let debt = l.debt().wide().strict_sub(proceeds).max(0);
    LendingHealth::new(
        Usd::from_wide(l.collateral().wide().strict_sub(sold))?,
        Usd::from_wide(debt)?,
        less(l.allowed_debt())?,
        less(l.liquidation_debt())?,
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::settings::{DeleverageOrder, LendingBand, Mode, TradingBand};
    use crate::units::Bps;

    fn settings() -> Settings {
        Settings {
            mode: Mode::Protect,
            trading: TradingBand {
                min: Bps::new(13_000),
                target: Bps::new(15_000),
                max: Bps::new(20_000),
            },
            lending: LendingBand {
                target: Bps::new(7_000),
                trigger: Bps::new(8_500),
                borrow_cap_ltv: Bps::new(5_000),
            },
            return_threshold: Usd::ZERO,
            max_slippage: Bps::new(50),
            deleverage_order: DeleverageOrder::TradingFirst,
        }
    }

    fn portfolio(collateral: i64, debt: i64) -> Portfolio {
        let usd = Usd::from_micros;
        Portfolio {
            lending: LendingHealth::new(usd(collateral), usd(debt), Usd::ZERO, Usd::ZERO).unwrap(),
            trading: TradingHealth::new(usd(10), Usd::ZERO, Usd::ZERO, Usd::ZERO, usd(10)).unwrap(),
        }
    }

    #[test]
    fn doing_nothing_changes_nothing() {
        let p = portfolio(100, 50);
        for action in [Action::None, Action::NoRemedy] {
            assert_eq!(simulate(&p, action, &settings()), Ok(p));
        }
    }

    #[test]
    fn selling_from_an_empty_position_is_an_error() {
        let action = Action::ReduceLending {
            collateral: Usd::from_micros(1),
        };
        assert_eq!(
            simulate(&portfolio(0, 5), action, &settings()),
            Err(MathError::InvalidDivisor)
        );
    }

    #[test]
    fn moving_more_than_there_is_is_an_error() {
        let repay = Action::RepayLending {
            amount: Usd::from_micros(11),
        };
        assert_eq!(
            simulate(&portfolio(100, 50), repay, &settings()),
            Err(MathError::NegativeValue)
        );
    }
}
