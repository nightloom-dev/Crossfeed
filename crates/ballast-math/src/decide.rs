//! The autopilot decision rule: one pure function from portfolio and settings to an action.
//!
//! Order of concerns:
//! 1. Trading venue below its minimum: top up from the lending venue if the
//!    borrow capacity can restore at least the minimum; otherwise close positions.
//! 2. Lending venue above its trigger: repay from free trading margin if that can
//!    bring it back under the trigger; otherwise deleverage in the owner's order:
//!    close part of the hedge to free margin for repaying, or sell collateral.
//! 3. Trading venue above its maximum: return excess margin to repay debt.
//!
//! Every remedy aims at the target, not just back over the boundary, so the next
//! small price move does not need another action.
//!
//! The function ignores [`crate::Mode`]: callers decide whether an action may run
//! (the program only in `Protect`) or only be reported (the keeper in `WarnOnly`).

use crate::MathError;
use crate::health::{LendingHealth, Portfolio, TradingHealth};
use crate::settings::{DeleverageOrder, Settings};
use crate::units::{Bps, Divisor, Rounding, Usd, div_round};

/// What the account should do now.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Action {
    /// Everything is within its band.
    None,
    /// Borrow `amount` on the lending venue and deposit it as trading margin.
    TopUpTrading {
        /// Amount to move.
        amount: Usd,
    },
    /// Withdraw `amount` of free trading margin and repay lending debt.
    RepayLending {
        /// Amount to move.
        amount: Usd,
    },
    /// Withdraw `amount` of excess trading margin and repay lending debt.
    ReturnExcess {
        /// Amount to move.
        amount: Usd,
    },
    /// Close `fraction` of every trading position (reduce-only).
    ReduceTrading {
        /// Share of each position to close.
        fraction: Bps,
    },
    /// Sell collateral worth `collateral` and repay debt with the proceeds.
    ReduceLending {
        /// Collateral value to sell.
        collateral: Usd,
    },
    /// A venue is in danger and nothing the account can do helps. The owner must be alerted.
    NoRemedy,
}

/// Decides the next action.
///
/// # Errors
/// [`MathError::InvalidSettings`] if `settings` are inconsistent;
/// [`MathError::Overflow`] if an amount the rule needs is too large for a [`Usd`], which
/// takes trillions of dollars.
pub fn decide(portfolio: &Portfolio, settings: &Settings) -> Result<Action, MathError> {
    settings.validate()?;
    let (l, t, s) = (&portfolio.lending, &portfolio.trading, settings);

    if t.is_below(s.trading.min) {
        let capacity = l.borrow_capacity(s.lending.borrow_cap_ltv, s.lending.trigger);
        if capacity >= t.shortfall_to(s.trading.min)? {
            let amount = t.shortfall_to(s.trading.target)?.min(capacity);
            return Ok(Action::TopUpTrading { amount });
        }
        return Ok(reduce_trading(t, s));
    }

    if l.is_above(s.lending.trigger) {
        let to_trigger = l.excess_debt_over(s.lending.trigger);
        let to_target = l.excess_debt_over(s.lending.target);
        let free = t.free_above(s.trading.target);
        if free >= to_trigger {
            return Ok(Action::RepayLending {
                amount: to_target.min(free),
            });
        }
        if s.deleverage_order == DeleverageOrder::TradingFirst
            && let Some(fraction) = hedge_reduction(t, s, to_trigger, to_target)?
        {
            return Ok(Action::ReduceTrading { fraction });
        }
        return reduce_lending(l, s);
    }

    if t.is_above(s.trading.max) {
        let excess = t.free_above(s.trading.target).min(l.debt());
        if excess.is_positive() && excess >= s.return_threshold {
            return Ok(Action::ReturnExcess { amount: excess });
        }
    }

    Ok(Action::None)
}

/// The trading venue is in danger and the lending venue cannot lend enough: close
/// enough of every position to restore the trading target. If even closing
/// everything does not restore it, close everything: without positions there is
/// nothing to liquidate.
fn reduce_trading(t: &TradingHealth, s: &Settings) -> Action {
    let fraction = t
        .reduction_to_ratio(s.trading.target, s.max_slippage)
        .unwrap_or(Bps::ONE);
    // Below the minimum the requirement at the target exceeds the equity, so some
    // closing is always needed and the fraction is positive. Requirements without
    // positions to close (for example, from resting orders) leave nothing to do.
    if t.notional().is_positive() && fraction > Bps::ZERO {
        Action::ReduceTrading { fraction }
    } else {
        Action::NoRemedy
    }
}

/// The hedge as the source of repayment: the smallest share of it to close so that the
/// freed margin can repay the lending venue to its target. If no share can, the share
/// that frees the most (usually all of it), as long as that clears the trigger.
/// `None` if there is no hedge or no share clears the trigger.
///
/// The share never shrinks as the debt grows: past the point where the target is out
/// of reach, the best share is exactly the one that reached it last.
fn hedge_reduction(
    t: &TradingHealth,
    s: &Settings,
    to_trigger: Usd,
    to_target: Usd,
) -> Result<Option<Bps>, MathError> {
    if !t.notional().is_positive() {
        return Ok(None);
    }
    let (ratio, slippage) = (s.trading.target, s.max_slippage);
    let fraction = if let Some(fraction) = t.reduction_to_free(ratio, to_target, slippage) {
        fraction
    } else {
        let (fraction, freed) = t.max_free(ratio, slippage)?;
        if freed < to_trigger {
            return Ok(None);
        }
        fraction
    };
    // Zero would mean enough is already free, which the caller has ruled out.
    Ok((fraction > Bps::ZERO).then_some(fraction))
}

/// Sell enough collateral, repaying debt with the proceeds net of slippage, to bring
/// `debt / liquidation_debt` down to the lending target. Assumes the sold collateral
/// carries the position's average liquidation weight.
fn reduce_lending(l: &LendingHealth, s: &Settings) -> Result<Action, MathError> {
    // (debt − C·K/1e4)·1e4 <= T·(liq − C·liq/coll)
    // => C >= (debt·1e4 − T·liq)·coll / (K·coll − T·liq),  K = 1e4 − slippage
    // Products of an amount and a ratio are below 2^95, so the need and the gain are
    // below 2^96 in magnitude.
    let coll = l.collateral().wide();
    let t_liq = l.liquidation_debt().times(s.lending.target);
    let need = l.debt().times(Bps::ONE).strict_sub(t_liq);
    let keep = Bps::ONE.wide().strict_sub(s.max_slippage.wide());
    let gain = coll.strict_mul(keep).strict_sub(t_liq);
    // Above the trigger the debt always exceeds the target (`need > 0`). Selling does
    // not help when the slippage costs more than the liquidation room it frees, as on
    // markets with a liquidation threshold close to 100%, or when there is nothing to
    // sell (no collateral leaves no gain).
    let (true, Some(gain)) = (need > 0, Divisor::new(gain)) else {
        return Ok(Action::NoRemedy);
    };
    // The one product here that inputs can overflow: up to 2^139.
    let product = need.checked_mul(coll).ok_or(MathError::Overflow)?;
    // At most the collateral, so it fits.
    let sell = div_round(product, gain, Rounding::Up).min(coll);
    Ok(Action::ReduceLending {
        collateral: Usd::saturating_from_wide(sell),
    })
}
