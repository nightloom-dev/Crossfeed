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
use crate::units::{BPS_ONE_I, Rounding, Usd, div_round, mul, sub};

/// Applies the expected effect of `action` to `portfolio`.
///
/// # Errors
/// [`MathError::Overflow`] on extreme values; [`MathError::NegativeValue`] if the
/// action is larger than what it moves (for example, repaying more than the debt).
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
        Action::ReduceTrading { fraction } => {
            let keep = sub(BPS_ONE_I, fraction.wide())?;
            let scale = |v: Usd| -> Result<Usd, MathError> {
                Usd::from_wide(div_round(mul(v.wide(), keep)?, BPS_ONE_I, Rounding::Up)?)
            };
            let closed = div_round(
                mul(t.notional().wide(), fraction.wide())?,
                BPS_ONE_I,
                Rounding::Up,
            )?;
            let cost = div_round(
                mul(closed, settings.max_slippage.wide())?,
                BPS_ONE_I,
                Rounding::Up,
            )?;
            let equity = Usd::from_wide(sub(t.equity().wide(), cost)?)?;
            let initial = scale(t.initial())?;
            // Estimate: the venue lets withdraw what exceeds the initial requirement,
            // except margin it keeps locked now, which is assumed to stay locked.
            let withdrawable = equity
                .checked_sub(initial)?
                .positive_part()
                .checked_sub(t.locked()?)?
                .positive_part();
            (
                *l,
                TradingHealth::new(
                    equity,
                    scale(t.maintenance())?,
                    initial,
                    scale(t.notional())?,
                    withdrawable,
                )?,
            )
        }
        Action::ReduceLending { collateral: sold } => {
            let coll = l.collateral().wide();
            if coll <= 0 {
                return Err(MathError::InvalidDivisor);
            }
            let pro_rata = |v: Usd| -> Result<i128, MathError> {
                div_round(mul(sold.wide(), v.wide())?, coll, Rounding::Up)
            };
            let keep = sub(BPS_ONE_I, settings.max_slippage.wide())?;
            let proceeds = div_round(mul(sold.wide(), keep)?, BPS_ONE_I, Rounding::Down)?;
            let debt = sub(l.debt().wide(), proceeds)?.max(0);
            (
                LendingHealth::new(
                    l.collateral().checked_sub(sold)?,
                    Usd::from_wide(debt)?,
                    Usd::from_wide(
                        sub(l.allowed_debt().wide(), pro_rata(l.allowed_debt())?)?.max(0),
                    )?,
                    Usd::from_wide(
                        sub(l.liquidation_debt().wide(), pro_rata(l.liquidation_debt())?)?.max(0),
                    )?,
                )?,
                *t,
            )
        }
    };
    Ok(Portfolio { lending, trading })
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
