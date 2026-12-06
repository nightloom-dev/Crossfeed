//! The lending health an autopilot decision reads (ADR 0009, "Health for a decision, in USDC").
//!
//! Everything here is arithmetic on numbers klend's refresh left in the obligation and its
//! debt reserve, so that the SDK can take the same steps and predict the program's decision
//! ([`decision_health`]):
//!
//! 1. **Prices liquidators cannot act on read as no position.** Unless the obligation and the
//!    debt reserve both passed the price checks klend's liquidation requires, the lending venue
//!    reads as [`no_position`]: zero everywhere. Nobody can liquidate on such prices, and the
//!    rule then protects the trading venue alone.
//! 2. **The unit is a base unit of the debt reserve's token, USDC.** A dollar value is divided
//!    by the [`Weight`] of one unit as debt: the reserve's price times the borrow factor klend
//!    applies to the obligation ([`borrow_factor_sf`]). Collateral and both limits are rounded
//!    down, the debt up ([`in_units`]). Phoenix counts a quote lot as a micro-dollar, and a
//!    quote lot is a base unit of USDC: both venues' health is then in one unit, which [`Usd`]
//!    carries, and every amount the rule returns is a token amount.
//! 3. **The room to borrow is what klend would lend now** ([`with_room`]): the obligation's
//!    room under the band in force less one unit, which the read after the borrow may round
//!    up, within the reserve's room ([`ReserveRoom::max_debt`]), less the origination fee
//!    ([`OriginationFee::receivable`]). The allowed debt becomes the debt
//!    plus the most a borrow could receive, so the rule never tops up by more. Unless both
//!    passed every price check, as klend requires to lend, there is no room; nor while klend
//!    refuses to lend for a flag of the market, the reserve or the obligation
//!    ([`Market::lends`], [`Reserve::lends`], [`Obligation::may_borrow`]): the rule then
//!    reduces on the trading venue instead of topping up.
//!
//! Every product is computed in `u128`. Where one would not fit, a value is refused
//! ([`BallastError::MathOverflow`]) and a room is zero: neither happens with numbers a reserve
//! could hold, and neither can make the rule borrow more.

use ballast_math::{LendingBand, LendingHealth, Rounding, Usd};
use pinocchio::program_error::ProgramError;

use super::PriceChecks;
use super::market::Market;
use super::obligation::{Obligation, Values};
use super::reserve::Reserve;
use crate::clock::Now;
use crate::error::BallastError;

/// klend's `_sf` values are fixed point with 60 fraction bits.
const SF_BITS: u32 = 60;
/// One, as an `_sf` value.
const SF_ONE: u128 = 1 << SF_BITS;
/// One half, as an `_sf` value.
const SF_HALF: u128 = 1 << (SF_BITS - 1);
/// A whole, in percent.
const PERCENT: u128 = 100;

/// The obligation's health for a decision, in base units of the debt reserve's token, from the
/// obligation and its debt reserve as klend's refresh left them in `now.slot` (ADR 0009,
/// steps 2 to 5).
///
/// - Unless both passed [`PriceChecks::LIQUIDATION`], or the reserve's price weighs nothing,
///   the lending venue reads as [`no_position`].
/// - Otherwise the obligation's values are converted ([`in_units`]) and given the room to
///   borrow ([`with_room`]) on the reserve's room at `now.unix_timestamp`: none unless both
///   passed [`PriceChecks::ALL`] and `market`, the reserve and the obligation let klend lend.
///
/// # Errors
/// - [`super::KaminoError::ObligationStale`] if either was not refreshed in `now.slot`, or was
///   marked stale since;
/// - [`BallastError::MathOverflow`] if the reserve's price times the borrow factor reaches 256
///   dollars a token, or a value exceeds what [`Usd`] holds.
pub fn decision_health(
    market: &Market,
    obligation: &Obligation,
    reserve: &Reserve,
    now: Now,
    band: &LendingBand,
) -> Result<LendingHealth, ProgramError> {
    obligation
        .last_update()
        .check_fresh(now.slot, PriceChecks::NONE)?;
    reserve
        .last_update()
        .check_fresh(now.slot, PriceChecks::NONE)?;
    let checks = obligation
        .last_update()
        .price_checks()
        .and(reserve.last_update().price_checks());
    if !checks.contains(PriceChecks::LIQUIDATION) {
        return Ok(no_position()?);
    }
    let in_elevation_group = obligation.in_elevation_group();
    let Some(weight) = Weight::new(
        reserve.market_price_sf(),
        borrow_factor_sf(reserve.borrow_factor_pct(), in_elevation_group),
        reserve.mint_decimals(),
    )?
    else {
        return Ok(no_position()?);
    };
    let health = in_units(&obligation.values(), &weight)?;
    let lends = market.lends() && reserve.lends(now.unix_timestamp) && obligation.may_borrow();
    let max_debt = if checks.contains(PriceChecks::ALL) && lends {
        reserve
            .room(in_elevation_group)
            .max_debt(now.unix_timestamp)
    } else {
        0
    };
    Ok(with_room(
        &health,
        band,
        max_debt,
        reserve.origination_fee(),
    )?)
}

/// The health of an obligation with no position: zero everywhere. An obligation klend has
/// closed reads so, and one whose prices liquidators cannot act on.
///
/// # Errors
/// None: zero is not negative.
pub fn no_position() -> Result<LendingHealth, BallastError> {
    Ok(LendingHealth::new(
        Usd::ZERO,
        Usd::ZERO,
        Usd::ZERO,
        Usd::ZERO,
    )?)
}

/// klend's borrow factor for an obligation, times 2^60 (`Reserve::borrow_factor_f`): one in an
/// elevation group; otherwise the reserve's factor in percent, never below one, with its
/// fraction cut to 60 bits as klend's `Fraction::from_percent` cuts it.
#[must_use]
pub fn borrow_factor_sf(borrow_factor_pct: u64, in_elevation_group: bool) -> u128 {
    if in_elevation_group {
        return SF_ONE;
    }
    // A u64 times 2^60 is below 2^124, and the divisor is not zero.
    u128::from(borrow_factor_pct)
        .checked_mul(SF_ONE)
        .and_then(|scaled| scaled.checked_div(PERCENT))
        .map_or(SF_ONE, |factor| factor.max(SF_ONE))
}

/// What a base unit of the debt token weighs as debt against an obligation's limits: the
/// reserve's price times the borrow factor.
///
/// The weight of a whole token is the product of two 60-bit fixed-point numbers, kept rounded
/// both ways: a value converted to units is rounded down by the heavier one and up by the
/// lighter one, so the result brackets the exact quotient.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Weight {
    /// A whole token's weight in dollars times 2^60, rounded down: at least one.
    lighter_sf: u128,
    /// The same, rounded up.
    heavier_sf: u128,
    /// Base units in a whole token: ten to the token's decimals.
    mint_factor: u128,
}

impl Weight {
    /// The weight of a token priced at `price_sf` dollars a whole token, times 2^60, with
    /// `borrow_factor_sf` ([`borrow_factor_sf`]) and `mint_decimals`. `None` if the weight
    /// rounds down to zero: nothing can be valued against such a price.
    ///
    /// # Errors
    /// [`BallastError::MathOverflow`] if the price times the borrow factor reaches 256 dollars
    /// a token, or the decimals 39.
    pub fn new(
        price_sf: u128,
        borrow_factor_sf: u128,
        mint_decimals: u64,
    ) -> Result<Option<Self>, BallastError> {
        let overflow = || BallastError::MathOverflow;
        let mint_factor = u32::try_from(mint_decimals)
            .ok()
            .and_then(|decimals| 10_u128.checked_pow(decimals))
            .ok_or_else(overflow)?;
        let product = price_sf
            .checked_mul(borrow_factor_sf)
            .ok_or_else(overflow)?;
        let lighter_sf = product.checked_shr(SF_BITS).ok_or_else(overflow)?;
        if lighter_sf == 0 {
            return Ok(None);
        }
        Ok(Some(Self {
            lighter_sf,
            heavier_sf: product.div_ceil(SF_ONE),
            mint_factor,
        }))
    }

    /// `value_sf`, dollars times 2^60, in base units of the token, rounded as asked.
    ///
    /// # Errors
    /// [`BallastError::MathOverflow`] if the result exceeds what [`Usd`] holds.
    pub fn units(&self, value_sf: u128, rounding: Rounding) -> Result<Usd, BallastError> {
        let overflow = || BallastError::MathOverflow;
        let weight = match rounding {
            Rounding::Down => self.heavier_sf,
            Rounding::Up => self.lighter_sf,
        };
        // value = whole × weight + rest, so value × factor / weight is whole × factor plus
        // rest × factor / weight, and only the second term is rounded. The rest is below the
        // weight, so no product exceeds the weight times the factor.
        let whole = value_sf.checked_div(weight).ok_or_else(overflow)?;
        let rest = value_sf.checked_rem(weight).ok_or_else(overflow)?;
        let scaled_rest = rest.checked_mul(self.mint_factor).ok_or_else(overflow)?;
        let part = match rounding {
            Rounding::Down => scaled_rest.checked_div(weight).ok_or_else(overflow)?,
            // The weight is at least one.
            Rounding::Up => scaled_rest.div_ceil(weight),
        };
        let units = whole
            .checked_mul(self.mint_factor)
            .and_then(|units| units.checked_add(part))
            .ok_or_else(overflow)?;
        Ok(Usd::from_micros(
            i64::try_from(units).map_err(|_| overflow())?,
        ))
    }
}

/// An obligation's values in base units of the debt token, each rounded against the account:
/// collateral and both limits down, the debt up.
///
/// # Errors
/// [`BallastError::MathOverflow`] if a value exceeds what [`Usd`] holds.
pub fn in_units(values: &Values, weight: &Weight) -> Result<LendingHealth, BallastError> {
    Ok(LendingHealth::new(
        weight.units(values.deposited_value_sf, Rounding::Down)?,
        weight.units(values.borrow_factor_adjusted_debt_value_sf, Rounding::Up)?,
        weight.units(values.allowed_borrow_value_sf, Rounding::Down)?,
        weight.units(values.unhealthy_borrow_value_sf, Rounding::Down)?,
    )?)
}

/// `health` with the room to borrow klend would really lend: the allowed debt becomes the debt
/// plus the most a borrow could receive with its debt, fee included, within both the band in
/// force ([`LendingHealth::borrow_capacity`]) less one unit, and `max_debt`, the reserve's room.
/// It never rises above the obligation's own allowed debt. A `max_debt` of zero leaves no room.
///
/// The unit is for the read after the borrow, which the top-up checks against the band. klend
/// truncates the values it records, and the program reads the debt rounded up by the lighter
/// weight ([`in_units`]), short of the true one by less than one part in its own size, about
/// 2^60 for USDC. A borrow of N units therefore reads as N and under N such parts: under one
/// unit for any borrow below about a trillion USDC, which the rounding up makes one.
///
/// # Errors
/// None for a health [`LendingHealth::new`] accepted: the allowed debt stays between zero and
/// the obligation's own.
pub fn with_room(
    health: &LendingHealth,
    band: &LendingBand,
    max_debt: u64,
    fee: OriginationFee,
) -> Result<LendingHealth, BallastError> {
    let overflow = || BallastError::MathOverflow;
    // Not negative, so it fits; so does what a borrow receives within it.
    let by_band = u64::try_from(
        health
            .borrow_capacity(band.borrow_cap_ltv, band.trigger)
            .micros(),
    )
    .map_err(|_| overflow())?;
    let receivable = fee.receivable(by_band.saturating_sub(1).min(max_debt));
    let receivable = Usd::from_micros(i64::try_from(receivable).map_err(|_| overflow())?);
    let allowed = health
        .debt()
        .checked_add(receivable)?
        .min(health.allowed_debt());
    Ok(LendingHealth::new(
        health.collateral(),
        health.debt(),
        allowed,
        health.liquidation_debt(),
    )?)
}

/// klend's origination fee: what a borrow owes on top of what it receives, as a rate times
/// 2^60 (`config.fees.origination_fee_sf`). The autopilot's borrows name no referrer, so the
/// fee is the protocol's whole.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct OriginationFee {
    rate_sf: u64,
}

impl OriginationFee {
    /// The fee at `rate_sf`, a rate times 2^60.
    #[must_use]
    pub const fn new(rate_sf: u64) -> Self {
        Self { rate_sf }
    }

    /// The debt klend records for a borrow that receives `amount`: the amount and its fee
    /// (`Reserve::calculate_borrow_exact`). The fee is the amount times the rate, at least one
    /// unit, rounded to the nearest unit, half up.
    ///
    /// `None` where klend refuses the borrow: nothing received, a fee that is not below the
    /// amount (`BorrowTooSmall`), or a debt beyond a `u64`.
    #[must_use]
    pub fn debt_of(self, amount: u64) -> Option<u64> {
        if amount == 0 {
            return None;
        }
        if self.rate_sf == 0 {
            return Some(amount);
        }
        // A u64 times a u64, or times 2^60: below 2^128.
        let fee_sf = u128::from(amount)
            .checked_mul(u128::from(self.rate_sf))?
            .max(SF_ONE);
        if fee_sf >= u128::from(amount).checked_mul(SF_ONE)? {
            return None;
        }
        let fee = fee_sf.checked_add(SF_HALF)?.checked_shr(SF_BITS)?;
        u64::try_from(fee).ok()?.checked_add(amount)
    }

    /// What to ask klend to lend so that a borrow receives at least `amount`: the amount, or
    /// two units for one where the borrow owes a fee, since klend then refuses to lend a single
    /// unit (`BorrowTooSmall`, [`Self::debt_of`]). The decision's room is never a single unit
    /// with a fee ([`Self::receivable`]), so two fit wherever one did (ADR 0009).
    #[must_use]
    pub const fn lendable(self, amount: u64) -> u64 {
        if amount == 1 && self.rate_sf != 0 {
            2
        } else {
            amount
        }
    }

    /// The most a borrow can receive with its debt, fee included, at most `max_debt`: the
    /// largest amount klend accepts whose [`Self::debt_of`] fits, or zero if none does.
    ///
    /// The debt grows by at least one unit with each unit received, and stays within half a
    /// unit of the amount times one plus the rate once the fee exceeds its minimum. The largest
    /// amount is then within one of `max_debt / (1 + rate)`, so three candidates are tried,
    /// from the highest.
    #[must_use]
    pub fn receivable(self, max_debt: u64) -> u64 {
        // A u64 times 2^60 is below 2^124, over a divisor of at least one.
        let estimate = u128::from(max_debt)
            .checked_mul(SF_ONE)
            .zip(SF_ONE.checked_add(u128::from(self.rate_sf)))
            .and_then(|(scaled, one_plus_rate)| scaled.checked_div(one_plus_rate))
            .and_then(|estimate| u64::try_from(estimate).ok())
            .unwrap_or(max_debt);
        let highest = estimate.saturating_add(1).min(max_debt);
        let lowest = estimate.saturating_sub(1);
        (lowest..=highest)
            .rev()
            .find(|&amount| self.debt_of(amount).is_some_and(|debt| debt <= max_debt))
            .unwrap_or(0)
    }
}

/// What limits a new borrow from the debt reserve, beyond the obligation's own limits: numbers
/// read from klend's `Reserve` ([`Reserve::room`]).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct ReserveRoom {
    /// The liquidity in the reserve's vault (`liquidity.total_available_amount`).
    pub available_amount: u64,
    /// What the reserve has lent, interest included, times 2^60
    /// (`liquidity.borrowed_amount_sf`).
    pub borrowed_amount_sf: u128,
    /// The fees the reserve keeps out of its liquidity, times 2^60: the protocol's, the
    /// referrers' and the referrers' pending (`liquidity.accumulated_protocol_fees_sf`,
    /// `accumulated_referrer_fees_sf`, `pending_referrer_fees_sf`).
    pub fees_sf: [u128; 3],
    /// The reserve's collateral tokens in circulation (`collateral.mint_total_supply`).
    pub collateral_supply: u64,
    /// The collateral tokens waiting in the reserve's withdrawal queue
    /// (`withdraw_queue.queued_collateral_amount`).
    pub queued_collateral: u64,
    /// The most the reserve lends (`config.borrow_limit`).
    pub borrow_limit: u64,
    /// For an obligation outside elevation groups: the most the reserve lends outside them,
    /// and what it has lent there (`config.borrow_limit_outside_elevation_group`,
    /// `borrowed_amount_outside_elevation_group`). `None` in an elevation group, whose own
    /// limits the decision does not read.
    pub outside_elevation_groups: Option<(u64, u64)>,
    /// The utilization, in percent, from which the reserve refuses to lend; zero for none
    /// (`config.utilization_limit_block_borrowing_above_pct`).
    pub utilization_limit_pct: u8,
    /// The cap on what may be borrowed per interval (`config.debt_withdrawal_cap`).
    pub debt_withdrawal_cap: WithdrawalCap,
}

impl ReserveRoom {
    /// The largest debt, in base units, fee included, a borrow could add at `unix_timestamp`:
    /// the least of
    /// - the borrow limit less what is lent;
    /// - the liquidity, less what the withdrawal queue claims;
    /// - what keeps the utilization below its limit;
    /// - outside elevation groups, that limit less what is lent outside them;
    /// - what the debt withdrawal cap leaves in its interval.
    #[must_use]
    pub fn max_debt(&self, unix_timestamp: i64) -> u64 {
        self.below_borrow_limit()
            .min(self.free_liquidity())
            .min(self.below_utilization_limit())
            .min(self.below_outside_limit())
            .min(self.debt_withdrawal_cap.room(unix_timestamp))
    }

    /// The borrow limit less what is lent, rounded up to a unit (`remaining_borrow_capacity`,
    /// against which klend compares the borrow and its fee).
    fn below_borrow_limit(&self) -> u64 {
        let lent = self.borrowed_amount_sf.div_ceil(SF_ONE);
        // At most the limit, so it fits.
        u64::try_from(u128::from(self.borrow_limit).saturating_sub(lent)).unwrap_or(0)
    }

    /// What the reserve's liquidity amounts to, times 2^60: what is in the vault and what is
    /// lent, less the fees kept out of it (`ReserveLiquidity::total_supply`). `None` if it is
    /// negative or beyond a `u128`.
    fn total_supply_sf(&self) -> Option<u128> {
        let [protocol, referrer, pending] = self.fees_sf;
        u128::from(self.available_amount)
            .checked_mul(SF_ONE)?
            .checked_add(self.borrowed_amount_sf)?
            .checked_sub(protocol)?
            .checked_sub(referrer)?
            .checked_sub(pending)
    }

    /// The liquidity a borrow may take (`freely_available_liquidity_amount`): what is in the
    /// vault less what the queued collateral is worth.
    fn free_liquidity(&self) -> u64 {
        self.queued_liquidity()
            .map_or(0, |queued| self.available_amount.saturating_sub(queued))
    }

    /// What the queued collateral is worth in liquidity (`queued_liquidity_amount`), rounded up
    /// where klend rounds it down: at the reserve's exchange rate, the liquidity over the
    /// collateral supply, both rounded up; one for one while either is zero, as klend's initial
    /// rate. `None` if a product does not fit.
    fn queued_liquidity(&self) -> Option<u64> {
        if self.queued_collateral == 0 {
            return Some(0);
        }
        let supply_sf = self.total_supply_sf()?;
        if self.collateral_supply == 0 || supply_sf == 0 {
            return Some(self.queued_collateral);
        }
        let worth = u128::from(self.queued_collateral)
            .checked_mul(supply_sf.div_ceil(SF_ONE))?
            .div_ceil(u128::from(self.collateral_supply));
        u64::try_from(worth).ok()
    }

    /// What keeps the utilization below its limit (`check_below_reserve_utilization_limit`):
    /// klend refuses a borrow that brings what is lent to the limit's share of the liquidity, or
    /// above. Here what is lent is rounded up and the liquidity down, and the room is cut by a
    /// unit more, or by one for each 2^60 units of liquidity, so that klend's 60-bit division
    /// cannot round a refused borrow into an accepted one. No limit at zero percent, but no
    /// room at all without liquidity, where klend's division fails.
    fn below_utilization_limit(&self) -> u64 {
        // klend divides by the liquidity whatever the limit, and fails on zero.
        let Some(supply_sf) = self.total_supply_sf().filter(|supply_sf| *supply_sf > 0) else {
            return 0;
        };
        if self.utilization_limit_pct == 0 {
            return u64::MAX;
        }
        let Some(supply) = supply_sf.checked_shr(SF_BITS) else {
            return 0;
        };
        let lent = self.borrowed_amount_sf.div_ceil(SF_ONE);
        let margin = supply.div_ceil(SF_ONE).max(1);
        // Below 2^68 times 255.
        let Some(limit) = supply
            .checked_mul(u128::from(self.utilization_limit_pct))
            .and_then(|scaled| scaled.checked_div(PERCENT))
        else {
            return 0;
        };
        let room = limit.saturating_sub(lent).saturating_sub(margin);
        u64::try_from(room).unwrap_or(u64::MAX)
    }

    /// Outside elevation groups, that limit less what is lent outside them
    /// (`update_elevation_group_debt_trackers_on_borrow`).
    fn below_outside_limit(&self) -> u64 {
        self.outside_elevation_groups
            .map_or(u64::MAX, |(limit, lent)| limit.saturating_sub(lent))
    }
}

/// klend's cap on what may be borrowed from a reserve per interval (`WithdrawalCaps`): at most
/// `capacity` in each `interval_seconds` from `interval_start`, of which `current_total` is
/// taken, repayments counting back. No cap while the interval is zero, though klend still
/// counts each borrow in an i64.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct WithdrawalCap {
    /// The most that may be borrowed in an interval (`config_capacity`).
    pub capacity: i64,
    /// What the current interval has taken (`current_total`).
    pub current_total: i64,
    /// When the current interval started, in Unix seconds (`last_interval_start_timestamp`).
    pub interval_start: u64,
    /// The interval's length (`config_interval_length_seconds`).
    pub interval_seconds: u64,
}

impl WithdrawalCap {
    /// What may still be borrowed at `unix_timestamp` (`remaining_withdrawal_caps_amount`, the
    /// interval starting afresh once it has elapsed), at most what klend's counter can add:
    /// an i64, cap or none. Zero where klend refuses any borrow: a negative capacity, or a time
    /// before the interval's start or before 1970.
    #[must_use]
    pub fn room(&self, unix_timestamp: i64) -> u64 {
        if self.interval_seconds == 0 {
            return i64::MAX.unsigned_abs();
        }
        if self.capacity < 0 {
            return 0;
        }
        let Some(elapsed) = u64::try_from(unix_timestamp)
            .ok()
            .and_then(|now| now.checked_sub(self.interval_start))
        else {
            return 0;
        };
        let taken = if elapsed >= self.interval_seconds {
            0
        } else {
            self.current_total
        };
        // Two i64s apart fit an i128. klend adds the borrow to its i64 counter, so no more
        // than an i64 may be borrowed at once; a negative room is none.
        let room = i128::from(self.capacity)
            .saturating_sub(i128::from(taken))
            .min(i128::from(i64::MAX));
        u64::try_from(room).unwrap_or(0)
    }
}

#[cfg(test)]
#[allow(
    clippy::arithmetic_side_effects,
    reason = "exact integers (num-bigint), and test values far inside u128 and u64"
)]
mod tests {
    use ballast_math::Bps;
    use klend_interface::Fraction;
    use klend_interface::state::PodU128;
    use num_bigint::BigUint;
    use proptest::prelude::*;

    use super::*;
    use crate::venues::kamino::KaminoError;
    use crate::venues::kamino::last_update::tests::last_update;
    use crate::venues::kamino::market::tests::market_data;
    use crate::venues::kamino::obligation::tests::obligation_data;
    use crate::venues::kamino::reserve::tests::reserve_data;

    /// A dollar, or one, as an `_sf` value.
    const DOLLAR: u128 = SF_ONE;
    /// USDC's decimals.
    const USDC_DECIMALS: u64 = 6;
    /// USDC's price on the research snapshot: 0.99973772 dollars, times 2^60.
    const SNAPSHOT_PRICE_SF: u128 = 1_152_619_116_354_618_692;
    /// A half percent, the fee in the tests that charge one.
    const HALF_PERCENT_SF: u64 = 5_764_607_523_034_234;

    fn big(value: u128) -> BigUint {
        BigUint::from(value)
    }

    /// klend's arithmetic for a borrow (klend 1.28.0: `lending_operations.rs`,
    /// `state/reserve.rs`, `withdrawal_cap_operations.rs`), with klend's own fixed-point type,
    /// to check the decision against.
    mod klend {
        use klend_interface::Fraction;
        use num_bigint::BigUint;

        use super::super::{ReserveRoom, WithdrawalCap};
        use super::big;

        /// `calculate_fees`, exclusive of the amount, for a borrow without a referrer: `None`
        /// for `BorrowTooSmall`.
        pub(super) fn fee(amount: u64, rate_sf: u64) -> Option<u64> {
            let rate = Fraction::from_bits(u128::from(rate_sf));
            let amount = Fraction::from_num(amount);
            if rate == Fraction::ZERO || amount == Fraction::ZERO {
                return Some(0);
            }
            let fee = (amount * rate).max(Fraction::from_num(1));
            (fee < amount).then(|| fee.round().to_num())
        }

        /// `Reserve::borrow_factor_f`.
        pub(super) fn borrow_factor(pct: u64, in_elevation_group: bool) -> Fraction {
            if in_elevation_group {
                Fraction::ONE
            } else {
                Fraction::ONE.max(Fraction::from_num(pct) / 100)
            }
        }

        /// `liquidity_amount_to_market_value`: the amount times the price over ten to the
        /// decimals, through a 256-bit product.
        pub(super) fn market_value(
            amount: Fraction,
            price_sf: u128,
            decimals: u64,
        ) -> Option<Fraction> {
            let factor_sf = BigUint::from(10_u8).pow(u32::try_from(decimals).ok()?) << 60;
            let bits = big(amount.to_bits()) * big(price_sf) / factor_sf;
            u128::try_from(bits).ok().map(Fraction::from_bits)
        }

        /// `ReserveLiquidity::total_supply`.
        fn total_supply(room: &ReserveRoom) -> Option<Fraction> {
            let [protocol, referrer, pending] = room.fees_sf.map(Fraction::from_bits);
            Fraction::from_num(room.available_amount)
                .checked_add(Fraction::from_bits(room.borrowed_amount_sf))?
                .checked_sub(protocol)?
                .checked_sub(referrer)?
                .checked_sub(pending)
        }

        /// `freely_available_liquidity_amount`.
        fn free_liquidity(room: &ReserveRoom) -> Option<u64> {
            let supply = total_supply(room)?;
            let queued = if room.collateral_supply == 0 || supply == Fraction::ZERO {
                room.queued_collateral
            } else {
                let worth = big(u128::from(room.queued_collateral)) * big(supply.to_bits())
                    / (big(u128::from(room.collateral_supply)) << 60);
                u64::try_from(worth).ok()?
            };
            Some(room.available_amount.saturating_sub(queued))
        }

        /// `check_and_update_withdrawal_caps` adding `amount`.
        fn withdrawal_cap(cap: &WithdrawalCap, amount: u64, now: i64) -> Result<(), &'static str> {
            if cap.interval_seconds == 0 {
                // The counter saturates, but the amount must still be an i64.
                return i64::try_from(amount)
                    .map(|_| ())
                    .map_err(|_| "MathOverflow");
            }
            let now = u64::try_from(now).map_err(|_| "negative time")?;
            if cap.interval_start > now {
                return Err("LastTimestampGreaterThanCurrent");
            }
            let current = if cap.interval_seconds <= now - cap.interval_start {
                0
            } else {
                cap.current_total
            };
            let remaining = if cap.capacity < 0 {
                0
            } else if current <= cap.capacity {
                u64::try_from(i128::from(cap.capacity) - i128::from(current)).unwrap()
            } else {
                0
            };
            if amount > remaining {
                return Err("WithdrawalCapReached");
            }
            current
                .checked_add(i64::try_from(amount).map_err(|_| "IntegerOverflow")?)
                .map(|_| ())
                .ok_or("MathOverflow")
        }

        /// What the reserve checks of a borrow that adds `debt`, fee included: its remaining
        /// capacity, its free liquidity, the debt withdrawal cap, the utilization limit and,
        /// outside elevation groups, that limit.
        pub(super) fn reserve_lends(
            room: &ReserveRoom,
            debt: u64,
            now: i64,
        ) -> Result<(), &'static str> {
            let debt_f = Fraction::from_num(debt);
            let borrowed = Fraction::from_bits(room.borrowed_amount_sf);
            let capacity = Fraction::from_num(room.borrow_limit).saturating_sub(borrowed);
            if capacity == Fraction::ZERO || debt_f > capacity {
                return Err("BorrowLimitExceeded");
            }
            let free = free_liquidity(room).ok_or("overflow")?;
            if debt_f > Fraction::from_num(free) {
                return Err("InsufficientLiquidity");
            }
            withdrawal_cap(&room.debt_withdrawal_cap, debt, now)?;
            let supply = total_supply(room).ok_or("overflow")?;
            let utilization = (borrowed + debt_f).checked_div(supply).ok_or("division")?;
            let limit = Fraction::from_num(room.utilization_limit_pct) / 100;
            if room.utilization_limit_pct != 0 && utilization >= limit {
                return Err("BorrowingAboveUtilizationRateDisabled");
            }
            if let Some((limit, lent)) = room.outside_elevation_groups
                && lent.checked_add(debt).is_none_or(|total| total > limit)
            {
                return Err("BorrowLimitExceeded");
            }
            Ok(())
        }
    }

    /// An obligation and its debt reserve, as numbers.
    #[derive(Clone, Copy, Debug)]
    struct Market {
        values: Values,
        price_sf: u128,
        borrow_factor_pct: u64,
        in_elevation_group: bool,
        fee: u64,
        room: ReserveRoom,
    }

    impl Market {
        fn weight(&self) -> Weight {
            Weight::new(
                self.price_sf,
                borrow_factor_sf(self.borrow_factor_pct, self.in_elevation_group),
                USDC_DECIMALS,
            )
            .unwrap()
            .unwrap()
        }

        /// The health a decision reads at `now`.
        fn health(&self, band: &LendingBand, now: i64) -> LendingHealth {
            let health = in_units(&self.values, &self.weight()).unwrap();
            with_room(
                &health,
                band,
                self.room.max_debt(now),
                OriginationFee::new(self.fee),
            )
            .unwrap()
        }

        /// What a borrow that receives `amount` adds to the obligation's debt value, as klend
        /// values it: the amount and its fee, priced, times the borrow factor.
        fn debt_value_of(&self, amount: u64) -> Option<Fraction> {
            let debt = amount + klend::fee(amount, self.fee)?;
            klend::market_value(Fraction::from_num(debt), self.price_sf, USDC_DECIMALS)?
                .checked_mul(klend::borrow_factor(
                    self.borrow_factor_pct,
                    self.in_elevation_group,
                ))
        }

        /// Whether klend lends `amount` to the obligation (`borrow_obligation_liquidity` with an
        /// exact amount), its prices passing every check.
        fn lends(&self, amount: u64, now: i64) -> Result<(), &'static str> {
            let fee = klend::fee(amount, self.fee).ok_or("BorrowTooSmall")?;
            let remaining = Fraction::from_bits(
                self.values
                    .allowed_borrow_value_sf
                    .saturating_sub(self.values.borrow_factor_adjusted_debt_value_sf),
            );
            let value = self.debt_value_of(amount).ok_or("overflow")?;
            if remaining == Fraction::ZERO || value > remaining {
                return Err("BorrowTooLarge");
            }
            klend::reserve_lends(&self.room, amount + fee, now)
        }
    }

    /// A reserve with room for anything: no limit binds.
    fn open_room() -> ReserveRoom {
        ReserveRoom {
            available_amount: u64::MAX / 4,
            borrowed_amount_sf: 0,
            fees_sf: [0; 3],
            collateral_supply: 0,
            queued_collateral: 0,
            borrow_limit: u64::MAX,
            outside_elevation_groups: Some((u64::MAX, 0)),
            utilization_limit_pct: 0,
            debt_withdrawal_cap: WithdrawalCap {
                capacity: 0,
                current_total: 0,
                interval_start: 0,
                interval_seconds: 0,
            },
        }
    }

    /// A band borrowing up to 70% of the collateral, triggered at 85% of the liquidation debt.
    fn band() -> LendingBand {
        LendingBand {
            target: Bps::new(7_500),
            trigger: Bps::new(8_500),
            borrow_cap_ltv: Bps::new(7_000),
        }
    }

    /// The snapshot's USDC reserve with $10 of collateral, $4 of debt, $8 allowed and $9 to
    /// liquidation.
    fn snapshot_market() -> Market {
        Market {
            values: Values {
                deposited_value_sf: 10 * DOLLAR,
                borrow_factor_adjusted_debt_value_sf: 4 * DOLLAR,
                allowed_borrow_value_sf: 8 * DOLLAR,
                unhealthy_borrow_value_sf: 9 * DOLLAR,
            },
            price_sf: SNAPSHOT_PRICE_SF,
            borrow_factor_pct: 100,
            in_elevation_group: false,
            fee: 0,
            room: open_room(),
        }
    }

    fn usdc(units: i64) -> Usd {
        Usd::from_micros(units)
    }

    #[test]
    fn values_are_in_base_units_of_usdc() {
        // $10 at 0.99973772 a USDC is 10.0026234… USDC: rounded down for the collateral and
        // the limits, up for the debt.
        let health = in_units(&snapshot_market().values, &snapshot_market().weight()).unwrap();
        assert_eq!(
            health,
            LendingHealth::new(
                usdc(10_002_623),
                usdc(4_001_050),
                usdc(8_002_098),
                usdc(9_002_361)
            )
            .unwrap()
        );
    }

    #[test]
    fn the_room_is_the_bands_within_the_reserves() {
        let market = snapshot_market();
        // The band's cap binds: 70% of the collateral, 7_001_836, less the debt and the unit
        // the read after the borrow may add.
        let health = market.health(&band(), 0);
        assert_eq!(health.allowed_debt(), usdc(7_001_835));
        assert_eq!(
            health.borrow_capacity(band().borrow_cap_ltv, band().trigger),
            usdc(3_000_785)
        );
        // The reserve's free liquidity binds.
        let scarce = Market {
            room: ReserveRoom {
                available_amount: 1_000_000,
                ..open_room()
            },
            ..market
        };
        assert_eq!(scarce.health(&band(), 0).allowed_debt(), usdc(5_001_050));
        // A half-percent fee: 2_985_856 received owe 3_000_785.
        let charged = Market {
            fee: HALF_PERCENT_SF,
            ..market
        };
        assert_eq!(charged.health(&band(), 0).allowed_debt(), usdc(6_986_906));
    }

    #[test]
    fn a_health_over_its_allowed_debt_keeps_it() {
        let over = LendingHealth::new(usdc(10), usdc(9), usdc(8), usdc(12)).unwrap();
        assert_eq!(
            with_room(&over, &band(), u64::MAX, OriginationFee::new(0)),
            Ok(over)
        );
        // No room keeps the debt as the limit.
        let under = LendingHealth::new(usdc(100), usdc(10), usdc(60), usdc(80)).unwrap();
        assert_eq!(
            with_room(&under, &band(), 0, OriginationFee::new(0)),
            Ok(LendingHealth::new(usdc(100), usdc(10), usdc(10), usdc(80)).unwrap())
        );
    }

    #[test]
    fn the_borrow_factor_is_klends() {
        assert_eq!(borrow_factor_sf(300, true), SF_ONE);
        assert_eq!(borrow_factor_sf(100, false), SF_ONE);
        assert_eq!(borrow_factor_sf(50, false), SF_ONE);
        assert_eq!(borrow_factor_sf(300, false), 3 * SF_ONE);
        assert_eq!(borrow_factor_sf(0, false), SF_ONE);
    }

    #[test]
    fn a_weightless_or_heavy_price_is_refused_or_none() {
        assert_eq!(Weight::new(0, SF_ONE, USDC_DECIMALS), Ok(None));
        // Below 2^-60 dollars a token.
        assert_eq!(Weight::new(1, SF_ONE - 1, USDC_DECIMALS), Ok(None));
        // 256 dollars a token times a borrow factor of one.
        assert_eq!(
            Weight::new(256 * SF_ONE, SF_ONE, USDC_DECIMALS),
            Err(BallastError::MathOverflow)
        );
        assert_eq!(
            Weight::new(SF_ONE, SF_ONE, 39),
            Err(BallastError::MathOverflow)
        );
        assert!(Weight::new(SF_ONE, SF_ONE, 38).unwrap().is_some());
    }

    #[test]
    fn a_value_beyond_usd_is_refused() {
        let weight = Weight::new(SF_ONE, SF_ONE, USDC_DECIMALS).unwrap().unwrap();
        // Ten trillion dollars is 10^19 base units of USDC: beyond an i64.
        assert_eq!(
            weight.units(10_000_000_000_000 * DOLLAR, Rounding::Down),
            Err(BallastError::MathOverflow)
        );
    }

    #[test]
    fn the_fee_is_klends_at_the_edges() {
        let fee = OriginationFee::new(HALF_PERCENT_SF);
        // One unit pays a fee of one: klend refuses it as too small.
        assert_eq!(fee.debt_of(1), None);
        assert_eq!(fee.debt_of(0), None);
        assert_eq!(fee.debt_of(2), Some(3));
        assert_eq!(OriginationFee::new(0).debt_of(7), Some(7));
        assert_eq!(OriginationFee::new(0).debt_of(0), None);
        // A fee of 100% or more leaves nothing to borrow.
        assert_eq!(OriginationFee::new(1 << 60).debt_of(1_000), None);
        assert_eq!(OriginationFee::new(1 << 60).receivable(u64::MAX), 0);
        for (max_debt, receivable) in [
            (3_000_786, 2_985_857),
            (1_000, 995),
            (201, 200),
            (100, 99),
            (3, 2),
            (2, 0),
            (0, 0),
        ] {
            assert_eq!(fee.receivable(max_debt), receivable, "{max_debt}");
        }
        assert_eq!(OriginationFee::new(0).receivable(u64::MAX), u64::MAX);
    }

    #[test]
    fn a_single_unit_with_a_fee_is_asked_as_two() {
        let fee = OriginationFee::new(HALF_PERCENT_SF);
        assert_eq!(fee.lendable(1), 2);
        assert!(fee.debt_of(fee.lendable(1)).is_some());
        for amount in [2, 3, 1_000_000, u64::MAX] {
            assert_eq!(fee.lendable(amount), amount);
        }
        // Without a fee klend lends a single unit.
        assert_eq!(OriginationFee::new(0).lendable(1), 1);
        assert_eq!(OriginationFee::new(1).lendable(1), 2);
    }

    #[test]
    fn the_withdrawal_cap_is_klends() {
        let cap = WithdrawalCap {
            capacity: 1_000,
            current_total: 300,
            interval_start: 5_000,
            interval_seconds: 100,
        };
        assert_eq!(cap.room(5_050), 700);
        // The interval elapsed: it starts afresh.
        assert_eq!(cap.room(5_100), 1_000);
        // Before the interval started, or before 1970: klend refuses.
        assert_eq!(cap.room(4_999), 0);
        assert_eq!(cap.room(-1), 0);
        // Taken beyond the capacity, or a negative capacity: nothing.
        assert_eq!(
            WithdrawalCap {
                current_total: 2_000,
                ..cap
            }
            .room(5_050),
            0
        );
        assert_eq!(
            WithdrawalCap {
                capacity: -1,
                current_total: -500,
                ..cap
            }
            .room(5_050),
            0
        );
        // Repayments counted back: no more than klend's i64 counter takes.
        assert_eq!(
            WithdrawalCap {
                capacity: i64::MAX,
                current_total: i64::MIN,
                ..cap
            }
            .room(5_050),
            u64::try_from(i64::MAX).unwrap()
        );
        // No interval, no cap: an i64 at most, as klend counts it.
        assert_eq!(
            WithdrawalCap {
                interval_seconds: 0,
                capacity: -1,
                ..cap
            }
            .room(-1),
            u64::try_from(i64::MAX).unwrap()
        );
    }

    /// Threat: T-44.
    #[test]
    fn each_reserve_limit_binds() {
        let lent = |units: u128| units * DOLLAR;
        let cases = [
            (
                ReserveRoom {
                    borrow_limit: 1_000,
                    borrowed_amount_sf: lent(400) + 1,
                    ..open_room()
                },
                599,
            ),
            (
                ReserveRoom {
                    available_amount: 5_000,
                    borrowed_amount_sf: lent(5_000),
                    collateral_supply: 4_000,
                    queued_collateral: 1_000,
                    ..open_room()
                },
                // The queued tenth of the collateral claims a tenth of 10_000 units... less,
                // at 2.5 units each: 2_500.
                2_500,
            ),
            (
                ReserveRoom {
                    available_amount: 2_000,
                    borrowed_amount_sf: lent(8_000),
                    utilization_limit_pct: 90,
                    ..open_room()
                },
                // 90% of 10_000 is 9_000, less 8_000 lent, less a unit.
                999,
            ),
            (
                ReserveRoom {
                    outside_elevation_groups: Some((10_000, 9_000)),
                    ..open_room()
                },
                1_000,
            ),
            (
                ReserveRoom {
                    outside_elevation_groups: None,
                    ..open_room()
                },
                u64::MAX / 4,
            ),
            (
                ReserveRoom {
                    debt_withdrawal_cap: WithdrawalCap {
                        capacity: 700,
                        current_total: 200,
                        interval_start: 0,
                        interval_seconds: 86_400,
                    },
                    ..open_room()
                },
                500,
            ),
            (
                ReserveRoom {
                    available_amount: 0,
                    ..open_room()
                },
                0,
            ),
        ];
        for (room, max_debt) in cases {
            assert_eq!(room.max_debt(10), max_debt, "{room:?}");
            if max_debt > 0 {
                assert_eq!(
                    klend::reserve_lends(&room, max_debt, 10),
                    Ok(()),
                    "{room:?}"
                );
            }
            if max_debt < u64::MAX / 4 {
                assert!(
                    klend::reserve_lends(&room, max_debt + 1, 10).is_err(),
                    "{room:?}"
                );
            }
        }
    }

    /// The decision's accounts: the snapshot's USDC reserve and an obligation, both refreshed
    /// in slot 9 with `obligation_checks` and `reserve_checks`.
    fn accounts(
        obligation_checks: PriceChecks,
        reserve_checks: PriceChecks,
        fill: impl FnOnce(&mut klend_interface::state::Obligation),
    ) -> (Vec<u8>, Vec<u8>) {
        let obligation = obligation_data(|obligation| {
            obligation.last_update = bytemuck::cast(last_update(9, false, obligation_checks));
            obligation.deposited_value_sf = PodU128::from_primitive(10 * DOLLAR);
            obligation.borrow_factor_adjusted_debt_value_sf = PodU128::from_primitive(4 * DOLLAR);
            obligation.allowed_borrow_value_sf = PodU128::from_primitive(8 * DOLLAR);
            obligation.unhealthy_borrow_value_sf = PodU128::from_primitive(9 * DOLLAR);
            fill(obligation);
        });
        let reserve = reserve_data(|reserve| {
            reserve.last_update = bytemuck::cast(last_update(9, false, reserve_checks));
            reserve.liquidity.market_price_sf = PodU128::from_primitive(SNAPSHOT_PRICE_SF);
            reserve.liquidity.mint_decimals = USDC_DECIMALS;
            reserve.liquidity.total_available_amount = 1_000_000;
            reserve.config.borrow_factor_pct = 300;
            reserve.config.borrow_limit = u64::MAX;
            reserve.config.borrow_limit_outside_elevation_group = u64::MAX;
        });
        (obligation, reserve)
    }

    fn read(obligation: &[u8], reserve: &[u8], slot: u64) -> Result<LendingHealth, ProgramError> {
        read_in(&market_data(|_| {}), obligation, reserve, slot)
    }

    fn read_in(
        market: &[u8],
        obligation: &[u8],
        reserve: &[u8],
        slot: u64,
    ) -> Result<LendingHealth, ProgramError> {
        decision_health(
            &super::Market::new(market).unwrap(),
            &Obligation::new(obligation).unwrap(),
            &Reserve::new(reserve).unwrap(),
            Now {
                slot,
                unix_timestamp: 1_800_000_000,
            },
            &band(),
        )
    }

    #[test]
    fn a_decision_reads_both_accounts_klend_refreshed() {
        let (obligation, reserve) = accounts(PriceChecks::ALL, PriceChecks::ALL, |_| {});
        // A borrow factor of 3: the dollar values weigh three times as much per unit, and the
        // reserve's million units bind the room.
        let health = read(&obligation, &reserve, 9).unwrap();
        assert_eq!(health.collateral(), usdc(3_334_207));
        assert_eq!(health.debt(), usdc(1_333_684));
        assert_eq!(health.liquidation_debt(), usdc(3_000_787));
        assert_eq!(health.allowed_debt(), usdc(2_333_684));
        // In an elevation group, the borrow factor is one.
        let (grouped, reserve) = accounts(PriceChecks::ALL, PriceChecks::ALL, |obligation| {
            obligation.elevation_group = 1;
        });
        let health = read(&grouped, &reserve, 9).unwrap();
        assert_eq!(health.collateral(), usdc(10_002_623));
        assert_eq!(health.debt(), usdc(4_001_050));
    }

    /// Threat: T-36.
    #[test]
    fn prices_klend_would_not_lend_on_leave_no_room() {
        for (obligation_checks, reserve_checks) in [
            (PriceChecks::LIQUIDATION, PriceChecks::ALL),
            (PriceChecks::ALL, PriceChecks::LIQUIDATION),
        ] {
            let (obligation, reserve) = accounts(obligation_checks, reserve_checks, |_| {});
            let health = read(&obligation, &reserve, 9).unwrap();
            assert_eq!(health.allowed_debt(), health.debt());
            assert_eq!(health.debt(), usdc(1_333_684));
        }
    }

    /// Threat: T-43.
    #[test]
    fn klend_flags_that_stop_its_lending_leave_no_room() {
        let (obligation, reserve) = accounts(PriceChecks::ALL, PriceChecks::ALL, |_| {});
        let open = read(&obligation, &reserve, 9).unwrap();
        assert!(open.allowed_debt() > open.debt());
        let no_room = |health: LendingHealth| {
            assert_eq!(health.allowed_debt(), health.debt());
            // Only the room goes: the position reads as before.
            assert_eq!(health.debt(), open.debt());
            assert_eq!(health.liquidation_debt(), open.liquidation_debt());
        };
        let disabled = market_data(|market| market.borrow_disabled = 1);
        no_room(read_in(&disabled, &obligation, &reserve, 9).unwrap());
        let (frozen, _) = accounts(PriceChecks::ALL, PriceChecks::ALL, |obligation| {
            obligation.borrowing_disabled = 1;
        });
        no_room(read(&frozen, &reserve, 9).unwrap());
        // The same reserve, obsolete: `config.status`, the first byte of its configuration.
        let mut obsolete = reserve.clone();
        obsolete[8 + core::mem::offset_of!(klend_interface::state::Reserve, config)] = 1;
        no_room(read(&obligation, &obsolete, 9).unwrap());
    }

    /// Threat: T-36.
    #[test]
    fn prices_liquidators_cannot_act_on_read_as_no_position() {
        let recent_only =
            PriceChecks::from_bits(PriceChecks::LOADED.bits() | PriceChecks::AGE.bits());
        for (obligation_checks, reserve_checks) in [
            (recent_only, PriceChecks::ALL),
            (PriceChecks::ALL, recent_only),
            (PriceChecks::NONE, PriceChecks::NONE),
        ] {
            let (obligation, reserve) = accounts(obligation_checks, reserve_checks, |_| {});
            assert_eq!(read(&obligation, &reserve, 9), Ok(no_position().unwrap()));
        }
        // A weightless price, likewise.
        let (obligation, _) = accounts(PriceChecks::ALL, PriceChecks::ALL, |_| {});
        let unpriced = reserve_data(|reserve| {
            reserve.last_update = bytemuck::cast(last_update(9, false, PriceChecks::ALL));
            reserve.liquidity.mint_decimals = USDC_DECIMALS;
        });
        assert_eq!(read(&obligation, &unpriced, 9), Ok(no_position().unwrap()));
    }

    /// Threat: T-24.
    #[test]
    fn a_decision_needs_both_refreshed_in_the_slot() {
        let (obligation, reserve) = accounts(PriceChecks::ALL, PriceChecks::ALL, |_| {});
        assert_eq!(
            read(&obligation, &reserve, 10),
            Err(KaminoError::ObligationStale.into())
        );
        let (_, stale) = accounts(PriceChecks::ALL, PriceChecks::ALL, |_| {});
        let mut stale = stale;
        let marked = reserve_data(|reserve| {
            reserve.last_update = bytemuck::cast(last_update(9, true, PriceChecks::ALL));
        });
        stale.copy_from_slice(&marked);
        assert_eq!(
            read(&obligation, &stale, 9),
            Err(KaminoError::ObligationStale.into())
        );
    }

    /// Reserve rooms from empty to plentiful: each limit open in some, binding in others.
    fn rooms() -> impl Strategy<Value = ReserveRoom> {
        let lent = (
            prop_oneof![1 => Just(0_u64), 9 => 1_u64..(1 << 50)],
            0_u128..(1 << 110),
            0_u128..(1 << 100),
        );
        let queue = prop_oneof![
            2 => Just((0_u64, 0_u64)),
            1 => (0_u64..(1 << 50), 0_u64..(1 << 48)),
        ];
        let borrow_limit = prop_oneof![2 => Just(u64::MAX), 1 => 0_u64..(1 << 52)];
        let outside_elevation_groups = prop_oneof![
            Just(None),
            Just(Some((u64::MAX, 0))),
            (0_u64..(1 << 52), 0_u64..(1 << 52)).prop_map(Some),
        ];
        let utilization_limit_pct = prop_oneof![2 => Just(0_u8), 3 => 1_u8..=110];
        let debt_withdrawal_cap = prop_oneof![
            1 => Just(WithdrawalCap {
                capacity: 0,
                current_total: 0,
                interval_start: 0,
                interval_seconds: 0,
            }),
            2 => (
                prop_oneof![1 => -(1_i64 << 50)..0, 4 => 0_i64..(1 << 50)],
                -(1_i64 << 50)..(1 << 50),
                0_u64..2_000,
                0_u64..2_000,
            )
                .prop_map(|(capacity, current_total, interval_start, interval_seconds)| {
                    WithdrawalCap {
                        capacity,
                        current_total,
                        interval_start,
                        interval_seconds,
                    }
                }),
        ];
        (
            lent,
            queue,
            borrow_limit,
            outside_elevation_groups,
            utilization_limit_pct,
            debt_withdrawal_cap,
        )
            .prop_map(
                |(
                    (available_amount, borrowed_amount_sf, fees),
                    (collateral_supply, queued_collateral),
                    borrow_limit,
                    outside_elevation_groups,
                    utilization_limit_pct,
                    debt_withdrawal_cap,
                )| {
                    // Fees no larger than what is lent, as a reserve accrues them.
                    let fees = fees.min(borrowed_amount_sf);
                    ReserveRoom {
                        available_amount,
                        borrowed_amount_sf,
                        fees_sf: [fees / 2, fees / 4, fees / 8],
                        collateral_supply,
                        queued_collateral,
                        borrow_limit,
                        outside_elevation_groups,
                        utilization_limit_pct,
                        debt_withdrawal_cap,
                    }
                },
            )
    }

    /// Most generated rooms have some limit binding at zero: properties that need room skip
    /// those, up to this many.
    const SKIPS: u32 = 50_000;

    proptest! {
        #![proptest_config(ProptestConfig {
            cases: 2_000,
            max_global_rejects: SKIPS,
            ..ProptestConfig::default()
        })]

        #[test]
        fn the_borrow_factor_matches_klends(pct in any::<u64>(), grouped in any::<bool>()) {
            prop_assert_eq!(
                borrow_factor_sf(pct, grouped),
                klend::borrow_factor(pct, grouped).to_bits()
            );
        }

        #[test]
        fn units_bracket_the_exact_quotient(
            value_sf in 0_u128..(1 << 110),
            price_sf in 1_u128..(1 << 66),
            pct in 0_u64..1_000,
            decimals in 0_u64..12,
        ) {
            let factor = borrow_factor_sf(pct, false);
            let Ok(Some(weight)) = Weight::new(price_sf, factor, decimals) else {
                return Ok(());
            };
            let ten_to_the_decimals = BigUint::from(10_u8).pow(u32::try_from(decimals).unwrap());
            let exact_numerator = (big(value_sf) * ten_to_the_decimals) << 60;
            let exact_denominator = big(price_sf) * big(factor);
            let (Ok(down), Ok(up)) = (
                weight.units(value_sf, Rounding::Down),
                weight.units(value_sf, Rounding::Up),
            ) else {
                return Ok(());
            };
            let down = big(u128::try_from(down.micros()).unwrap());
            let up = big(u128::try_from(up.micros()).unwrap());
            prop_assert!(&down * &exact_denominator <= exact_numerator);
            prop_assert!(&up * &exact_denominator >= exact_numerator);
        }

        #[test]
        fn the_debt_of_a_borrow_is_klends(
            amount in any::<u64>(),
            rate_sf in prop_oneof![Just(0_u64), 1_u64..(1 << 56), any::<u64>()],
        ) {
            let expected = klend::fee(amount, rate_sf)
                .filter(|_| amount > 0)
                .and_then(|fee| amount.checked_add(fee));
            prop_assert_eq!(OriginationFee::new(rate_sf).debt_of(amount), expected);
        }

        #[test]
        fn the_receivable_amount_is_the_largest(
            max_debt in prop_oneof![0_u64..3_000, any::<u64>()],
            rate_sf in prop_oneof![Just(0_u64), 1_u64..(1 << 50), 1_u64..(1 << 60), any::<u64>()],
        ) {
            let fee = OriginationFee::new(rate_sf);
            let receivable = fee.receivable(max_debt);
            if receivable > 0 {
                prop_assert!(fee.debt_of(receivable).is_some_and(|debt| debt <= max_debt));
            }
            // Nothing larger fits: the debt grows with the amount.
            prop_assert!(fee.debt_of(receivable + 1).is_none_or(|debt| debt > max_debt));
            if max_debt < 3_000 {
                let brute = (0..=max_debt)
                    .rev()
                    .find(|&amount| fee.debt_of(amount).is_some_and(|debt| debt <= max_debt))
                    .unwrap_or(0);
                prop_assert_eq!(receivable, brute);
            }
        }

        /// Threat: T-20, T-44.
        #[test]
        fn klend_lends_what_the_reserve_room_allows(
            room in rooms(),
            now in 0_i64..4_000,
            share in 0_u64..=1_000,
        ) {
            let max_debt = room.max_debt(now);
            prop_assume!(max_debt > 0);
            let debt = (u128::from(max_debt) * u128::from(share) / 1_000).max(1);
            let debt = u64::try_from(debt).unwrap();
            prop_assert_eq!(klend::reserve_lends(&room, debt, now), Ok(()));
        }

        /// The ADR's promise: a top-up of any amount within the decision's room is a borrow
        /// klend accepts, and its debt, fee included, stays within the band's cap and trigger,
        /// in klend's values and in the program's own read of them after the borrow, the
        /// check `top_up_trading` makes.
        ///
        /// Threat: T-20.
        #[test]
        fn a_top_up_within_the_room_lands_inside_the_band(
            collateral in (1_u128 << 50)..(1 << 100),
            (allowed_ppm, liquidation_ppm, debt_ppm) in (
                0_u128..=1_000_000,
                0_u128..=1_000_000,
                prop_oneof![Just(0_u128), 0_u128..=1_050_000],
            ),
            price_sf in (SF_ONE / 2)..(2 * SF_ONE),
            borrow_factor_pct in prop_oneof![Just(100_u64), 100_u64..400],
            in_elevation_group in any::<bool>(),
            fee in prop_oneof![Just(0_u64), 1_u64..(1 << 54)],
            room in rooms(),
            now in 0_i64..4_000,
            share in prop_oneof![Just(1_000_u64), 0_u64..=1_000],
            (cap, trigger) in (1_u32..9_000, 1_u32..10_000),
        ) {
            // Debts mostly below the band's limits, to land where a top-up is possible.
            let allowed = collateral * allowed_ppm / 1_000_000;
            let liquidation = collateral * liquidation_ppm / 1_000_000;
            let limit = allowed
                .min(collateral * u128::from(cap) / 10_000)
                .min(liquidation * u128::from(trigger) / 10_000);
            let debt = limit * debt_ppm / 1_000_000;
            let market = Market {
                values: Values {
                    deposited_value_sf: collateral,
                    borrow_factor_adjusted_debt_value_sf: debt,
                    allowed_borrow_value_sf: allowed,
                    unhealthy_borrow_value_sf: liquidation,
                },
                price_sf,
                borrow_factor_pct,
                in_elevation_group,
                fee,
                room,
            };
            let band = LendingBand {
                target: Bps::new(trigger / 2),
                trigger: Bps::new(trigger),
                borrow_cap_ltv: Bps::new(cap),
            };
            let health = market.health(&band, now);
            let capacity = health.borrow_capacity(band.borrow_cap_ltv, band.trigger);
            let capacity = u64::try_from(capacity.micros()).unwrap();
            // klend refuses one unit with a fee: the room is never just that.
            prop_assert!(fee == 0 || capacity != 1);
            prop_assume!(capacity > 0);
            // What the autopilot asks klend for a top-up of a share of the capacity.
            let amount = (u128::from(capacity) * u128::from(share) / 1_000).max(1);
            let amount = OriginationFee::new(fee).lendable(u64::try_from(amount).unwrap());
            prop_assert!(amount <= capacity);
            prop_assert_eq!(market.lends(amount, now), Ok(()));
            let added = market.debt_value_of(amount).unwrap().to_bits();
            let after = big(debt) + big(added);
            prop_assert!(&after * 10_000_u32 <= big(collateral) * cap);
            prop_assert!(&after * 10_000_u32 <= big(liquidation) * trigger);
            // The read after the borrow rounds the debt up by the lighter weight: one unit
            // more than was borrowed when the weight has a fraction, from a debt read exactly.
            let refreshed = Values {
                borrow_factor_adjusted_debt_value_sf: debt + added,
                ..market.values
            };
            let read = in_units(&refreshed, &market.weight()).unwrap();
            prop_assert_eq!(crate::envelope::lending(&read, &band), Ok(()));
        }
    }
}
