//! Kamino's side of the autopilot (ADR 0009): the lending venue as an autopilot instruction
//! holds it, from the read its decision takes to the read after its action.
//!
//! The instruction checks Kamino's accounts once ([`Lending::new`]), refreshes the reserves
//! and the obligation once, and reads the obligation's health for the decision
//! ([`Lending::decision_health`]). Its action runs on what that refresh left: klend requires
//! the reserves and the obligation refreshed in the slot and unchanged since, and between the
//! read and the action the instruction calls only Phoenix, which does not touch them. The
//! composition guard keeps any other program's instruction out of the transaction
//! ([`crate::guard`]).
//!
//! An obligation klend has closed, after the withdrawal that left it no position, reads as no
//! position: zero collateral, zero debt, zero limits ([`no_position`]). The rule never tops up
//! from it or repays it, so a remedy on the trading venue alone still runs.
//!
//! A top-up borrows on that refresh ([`Lending::borrow`]), and a repayment from trading
//! margin repays on it ([`Repayment::repay`]). Each then refreshes the debt reserve and the
//! obligation, which it marked stale, to read the health after it the same way.
//!
//! A repayment's accounts are checked before the instruction sends anything
//! ([`Lending::repayment`]): it first withdraws the USDC it repays with. `finish_withdrawal`
//! takes no decision: it refreshes before it repays, and repays only debt there is
//! ([`Repayment::repay_if_owed`]).

use ballast_math::{LendingBand, LendingHealth};
use pinocchio::account_info::AccountInfo;
use pinocchio::program_error::ProgramError;

use super::accounts::{Debt, Owner, Programs, Refresh, Side};
use super::cpi;
use super::decision::no_position;
use super::{KaminoConfig, KaminoError, PriceChecks};
use crate::clock::Now;
use crate::error::BallastError;
use crate::instruction::{AccountSpec, concat};
use crate::token::{self, Flow};
use crate::venues::lending::{Borrowed, Repaid};

/// The lending venue's accounts every autopilot instruction takes: [`Programs`], then
/// [`Refresh`].
pub const ACCOUNTS: [AccountSpec; Programs::LEN + Refresh::LEN] =
    concat(&[&Programs::ACCOUNTS, &Refresh::ACCOUNTS]);

/// Kamino's accounts an autopilot instruction holds, checked.
#[derive(Clone, Copy, Debug)]
pub struct Lending<'a> {
    programs: Programs<'a>,
    refresh: Refresh<'a>,
}

impl<'a> Lending<'a> {
    /// Checks `accounts`, [`ACCOUNTS`], against the venue's configuration. The obligation may
    /// be one klend has closed.
    ///
    /// # Errors
    /// [`BallastError::WrongAccountCount`] unless there are as many accounts as
    /// [`ACCOUNTS`]; an error of [`Programs::new`] or [`Refresh::new_or_closed`].
    pub fn new(config: &KaminoConfig, accounts: &'a [AccountInfo]) -> Result<Self, ProgramError> {
        if accounts.len() != ACCOUNTS.len() {
            return Err(BallastError::WrongAccountCount.into());
        }
        let (programs, refresh) = accounts
            .split_at_checked(Programs::LEN)
            .ok_or(BallastError::WrongAccountCount)?;
        Ok(Self {
            programs: Programs::new(programs)?,
            refresh: Refresh::new_or_closed(refresh, config)?,
        })
    }

    /// The instructions sysvar, checked by its address: what the composition guard reads.
    #[must_use]
    pub const fn instructions_sysvar(&self) -> &'a AccountInfo {
        self.programs.instructions
    }

    /// Refreshes both reserves and the obligation, then reads the obligation's health for a
    /// decision as of `now`, with the room to borrow under `band`
    /// ([`Refresh::decision_health`]). A closed obligation reads as no position, with nothing
    /// refreshed.
    ///
    /// # Errors
    /// What klend returns for a refresh; an error of [`Refresh::decision_health`].
    pub fn decision_health(
        &self,
        now: Now,
        band: &LendingBand,
    ) -> Result<LendingHealth, ProgramError> {
        if self.refresh.obligation_closed() {
            return Ok(no_position()?);
        }
        cpi::refresh(&self.refresh)?;
        self.refresh.decision_health(now, band)
    }

    /// Borrows at least `amount` of USDC into the Ballast account `ballast`'s token account
    /// among `accounts`, [`Debt`]'s, on what the decision's refresh left; then refreshes the
    /// debt reserve and the obligation, which the borrow marked stale, and reads the
    /// obligation's health for a decision as of `now` under `band`.
    ///
    /// klend refuses to lend a single unit when a borrow owes a fee, so a borrow of one asks
    /// for two then ([`super::decision::OriginationFee::lendable`]): the decision's room is
    /// never a single unit with a fee, so two fit wherever one did. With debt after the
    /// borrow, the health is read only with every price check passed, as klend required them
    /// to lend.
    ///
    /// # Errors
    /// - [`KaminoError::ObligationClosed`] if klend closed the obligation: nothing to borrow
    ///   against;
    /// - an error of [`Owner::new`] or [`Debt::new`], before anything is sent;
    /// - what klend returns;
    /// - [`BallastError::UnexpectedBalance`] if the token account's balance fell;
    /// - an error of [`Refresh::health`] or [`Refresh::decision_health`].
    pub fn borrow(
        &self,
        ballast: &AccountInfo,
        accounts: &[AccountInfo],
        amount: u64,
        now: Now,
        band: &LendingBand,
    ) -> Result<Borrowed, ProgramError> {
        if self.refresh.obligation_closed() {
            return Err(KaminoError::ObligationClosed.into());
        }
        let owner = Owner::new(ballast)?;
        let debt = Debt::new(accounts, &self.refresh, &owner)?;
        let asked = self.refresh.origination_fee()?.lendable(amount);
        let received = token::measure(debt.token_account, Flow::In, || {
            cpi::borrow(&self.programs, &self.refresh, &debt, &owner, asked)
        })?;
        cpi::refresh_reserve(&self.refresh, Side::Debt)?;
        cpi::refresh_obligation(&self.refresh)?;
        self.refresh.health(now.slot, PriceChecks::ALL)?;
        Ok(Borrowed {
            asked,
            received,
            health: self.refresh.decision_health(now, band)?,
        })
    }

    /// Checks `accounts`, [`Debt`]'s, for a repayment from the Ballast account `ballast`'s
    /// token account among them, before the instruction sends anything.
    ///
    /// # Errors
    /// An error of [`Owner::new`] or [`Debt::new`].
    pub fn repayment<'b>(
        &self,
        ballast: &'b AccountInfo,
        accounts: &'b [AccountInfo],
    ) -> Result<Repayment<'b>, ProgramError>
    where
        'a: 'b,
    {
        let owner = Owner::new(ballast)?;
        let debt = Debt::new(accounts, &self.refresh, &owner)?;
        Ok(Repayment {
            programs: self.programs,
            refresh: self.refresh,
            owner,
            debt,
        })
    }
}

/// Kamino's accounts of a repayment by an autopilot instruction, checked
/// ([`Lending::repayment`]).
#[derive(Clone, Copy, Debug)]
pub struct Repayment<'a> {
    programs: Programs<'a>,
    refresh: Refresh<'a>,
    owner: Owner<'a>,
    debt: Debt<'a>,
}

impl Repayment<'_> {
    /// Repays up to `amount` of the debt from the account's token account, on what the
    /// decision's refresh left; then refreshes the debt reserve and the obligation, which the
    /// repayment marked stale, and reads the obligation's health for a decision as of `now`
    /// under `band`. klend repays at most the debt: the rest stays in the token account.
    ///
    /// # Errors
    /// - [`KaminoError::ObligationClosed`] if klend closed the obligation: it owes nothing;
    /// - what klend returns;
    /// - [`BallastError::UnexpectedBalance`] if the token account's balance rose;
    /// - an error of [`Refresh::decision_health`].
    pub fn repay(&self, amount: u64, now: Now, band: &LendingBand) -> Result<Repaid, ProgramError> {
        if self.refresh.obligation_closed() {
            return Err(KaminoError::ObligationClosed.into());
        }
        let repaid = self.send(amount)?;
        cpi::refresh_reserve(&self.refresh, Side::Debt)?;
        cpi::refresh_obligation(&self.refresh)?;
        Ok(Repaid {
            repaid,
            health: self.refresh.decision_health(now, band)?,
        })
    }

    /// Repays up to `amount` of the debt from the account's token account, for an instruction
    /// that took no decision: it refreshes both reserves and the obligation first, as klend
    /// requires. Nothing is sent if `amount` is zero, if klend closed the obligation, or if it
    /// has no debt: the USDC then stays in the token account. klend repays at most the debt.
    /// Where `amount` would leave a debt klend refuses to leave, worth less than the market's
    /// smallest net value, it repays the whole debt if the token account holds it, or less
    /// ([`repayable`]). Returns what left the token account.
    ///
    /// # Errors
    /// - what klend returns;
    /// - an error of [`Refresh::positions`] or [`Refresh::debt_floor`];
    /// - [`BallastError::UnexpectedBalance`] if the token account's balance rose.
    pub fn repay_if_owed(&self, amount: u64) -> Result<u64, ProgramError> {
        if amount == 0 || self.refresh.obligation_closed() {
            return Ok(0);
        }
        cpi::refresh(&self.refresh)?;
        let Some(borrowed_sf) = self
            .refresh
            .positions()?
            .borrow
            .map(|borrow| borrow.borrowed_amount_sf)
            .filter(|borrowed_sf| *borrowed_sf > 0)
        else {
            return Ok(0);
        };
        let balance = token::balance(self.debt.token_account)?;
        match repayable(amount, balance, borrowed_sf, &self.refresh.debt_floor()?) {
            0 => Ok(0),
            amount => self.send(amount),
        }
    }

    /// Sends klend's repayment of `amount` and measures what left the token account.
    fn send(&self, amount: u64) -> Result<u64, ProgramError> {
        token::measure(self.debt.token_account, Flow::Out, || {
            cpi::repay(
                &self.programs,
                &self.refresh,
                &self.debt,
                &self.owner,
                amount,
            )
        })
    }
}

/// klend's `_sf` values are fixed point with 60 fraction bits.
const SF_BITS: u32 = 60;

/// What a partial repayment must leave of the debt, and what the debt's token is worth, as the
/// last refresh left them ([`Refresh::debt_floor`]): klend refuses a repayment that leaves a
/// debt worth more than nothing but less than the market's smallest net value
/// (`NetValueRemainingTooSmall`).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct DebtFloor {
    /// The market's smallest net value, in dollars times 2^60
    /// (`min_net_value_in_obligation_sf`).
    pub min_value_sf: u128,
    /// The debt token's price, in dollars times 2^60 (`liquidity.market_price_sf`).
    pub price_sf: u128,
    /// The debt token's decimals (`liquidity.mint_decimals`).
    pub decimals: u64,
}

impl DebtFloor {
    /// Base units in a whole token; `None` beyond a `u128`.
    fn unit_scale(&self) -> Option<u128> {
        10_u128.checked_pow(u32::try_from(self.decimals).ok()?)
    }

    /// What `units` of the debt's token are worth, in dollars times 2^60, rounded down: no
    /// more than klend values them. `None` beyond a `u128`, a value far above any floor.
    fn value_sf(&self, units: u64) -> Option<u128> {
        u128::from(units)
            .checked_mul(self.price_sf)?
            .checked_div(self.unit_scale()?)
    }

    /// The fewest units worth at least the floor, and one more for klend's rounding; `None`
    /// for a price of zero or numbers beyond a `u64`.
    fn least_units(&self) -> Option<u64> {
        let scaled = self.min_value_sf.checked_mul(self.unit_scale()?)?;
        let units = scaled.checked_div(self.price_sf)?;
        let units = if units.checked_mul(self.price_sf)? < scaled {
            units.checked_add(1)?
        } else {
            units
        };
        u64::try_from(units).ok()?.checked_add(1)
    }
}

/// What to send klend to repay up to `amount` of a debt of `borrowed_sf`, base units times
/// 2^60, from a token account holding `balance`:
/// - `amount` if it covers the debt, which klend then repays whole, or if it leaves a debt
///   worth at least the floor with a unit to spare for klend's rounding;
/// - otherwise `u64::MAX`, klend's "the whole debt", if the balance covers it;
/// - otherwise the most of `amount` that leaves the floor's least units, which may be nothing.
#[must_use]
pub fn repayable(amount: u64, balance: u64, borrowed_sf: u128, floor: &DebtFloor) -> u64 {
    let owed = borrowed_sf.div_ceil(1 << SF_BITS);
    if u128::from(amount) >= owed {
        return amount;
    }
    let whole = u64::try_from(borrowed_sf >> SF_BITS).unwrap_or(u64::MAX);
    // A unit to spare, and the debt's fraction dropped: no more than klend counts.
    let left = whole.saturating_sub(amount).saturating_sub(1);
    if floor
        .value_sf(left)
        .is_none_or(|value| value >= floor.min_value_sf)
    {
        return amount;
    }
    if u128::from(balance) >= owed {
        return u64::MAX;
    }
    floor
        .least_units()
        .map_or(0, |keep| whole.saturating_sub(keep).min(amount))
}

#[cfg(test)]
#[allow(
    clippy::arithmetic_side_effects,
    reason = "test amounts far inside u64 and u128"
)]
mod tests {
    use super::*;

    /// A dollar, as an `_sf` value.
    const DOLLAR: u128 = 1 << SF_BITS;
    /// A dollar in base units of USDC.
    const USDC: u64 = 1_000_000;

    /// The JLP market's floor on the snapshot, a cent, with USDC at a dollar.
    const CENT: DebtFloor = DebtFloor {
        min_value_sf: DOLLAR / 100,
        price_sf: DOLLAR,
        decimals: 6,
    };

    /// A debt of `units`, with a third of a unit of interest.
    fn debt(units: u64) -> u128 {
        u128::from(units) * DOLLAR + DOLLAR / 3
    }

    #[test]
    fn an_amount_that_covers_the_debt_or_leaves_enough_is_sent() {
        // klend repays at most the debt, its fraction rounded up.
        assert_eq!(
            repayable(101 * USDC, 0, debt(100 * USDC), &CENT),
            101 * USDC
        );
        assert_eq!(
            repayable(100 * USDC + 1, 0, debt(100 * USDC), &CENT),
            100 * USDC + 1
        );
        // A dollar left.
        assert_eq!(repayable(99 * USDC, 0, debt(100 * USDC), &CENT), 99 * USDC);
        // A cent and a unit left, the unit spared for klend's rounding.
        assert_eq!(
            repayable(100 * USDC - 10_001, 0, debt(100 * USDC), &CENT),
            100 * USDC - 10_001
        );
        // No floor.
        let none = DebtFloor {
            min_value_sf: 0,
            ..CENT
        };
        assert_eq!(
            repayable(100 * USDC, 0, debt(100 * USDC), &none),
            100 * USDC
        );
    }

    #[test]
    fn a_dust_debt_is_repaid_whole_where_the_balance_covers_it() {
        // Interest of a third of a unit since the withdrawal was asked for: the debt's units,
        // its fraction, left. The balance holds the debt rounded up.
        let borrowed = debt(100 * USDC);
        assert_eq!(
            repayable(100 * USDC, 100 * USDC + 1, borrowed, &CENT),
            u64::MAX
        );
        // Less than a cent left, or a cent without a unit to spare.
        assert_eq!(
            repayable(100 * USDC - 9_999, 100 * USDC + 1, borrowed, &CENT),
            u64::MAX
        );
        assert_eq!(
            repayable(100 * USDC - 10_000, 100 * USDC + 1, borrowed, &CENT),
            u64::MAX
        );
    }

    #[test]
    fn a_dust_debt_the_balance_does_not_cover_keeps_the_floor() {
        let borrowed = debt(100 * USDC);
        // The floor's 10,000 units and one: what klend's rounding could take.
        assert_eq!(
            repayable(100 * USDC, 100 * USDC, borrowed, &CENT),
            100 * USDC - 10_001
        );
        // A debt below the floor: nothing to leave above it, so nothing is repaid.
        assert_eq!(repayable(5_000, 5_000, debt(5_000), &CENT), 0);
        // A weightless price: no units are worth the floor.
        let unpriced = DebtFloor {
            price_sf: 0,
            ..CENT
        };
        assert_eq!(repayable(100 * USDC, 0, borrowed, &unpriced), 0);
    }

    #[test]
    fn what_is_left_is_never_dust() {
        // Whatever is sent short of the whole debt leaves at least the floor: the debt left is
        // worth the floor or more, rounded down.
        for units in [1, 9_999, 10_000, 10_001, 20_000, 100 * USDC] {
            for amount in [
                1,
                units / 2,
                units.saturating_sub(10_001),
                units.saturating_sub(1),
                units,
            ] {
                for balance in [0, units, units + 1] {
                    let borrowed = debt(units);
                    let sent = repayable(amount, balance, borrowed, &CENT);
                    if sent == 0 || sent == u64::MAX || u128::from(sent) * DOLLAR >= borrowed {
                        continue;
                    }
                    let left = (borrowed - u128::from(sent) * DOLLAR) >> SF_BITS;
                    assert!(
                        u128::from(u64::try_from(left).unwrap()) * CENT.price_sf / 1_000_000
                            >= CENT.min_value_sf,
                        "{units} {amount} {balance} {sent}"
                    );
                }
            }
        }
    }
}
