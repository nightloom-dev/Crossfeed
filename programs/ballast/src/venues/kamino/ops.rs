//! Kamino's side of the lending role ([`crate::venues::lending`]): each operation in the steps
//! of [`super`].
//!
//! 1. Check the accounts: [`Programs`], [`Refresh`] and the operation's group, [`Collateral`]
//!    or [`Debt`].
//! 2. Refresh both reserves and the obligation: klend runs an operation only on accounts
//!    refreshed in the slot.
//! 3. Run the operation, the PDA signing, and measure what moved through the account's token
//!    account ([`token::measure`]).
//! 4. After a withdrawal or a borrow, which can add risk: refresh the reserve operated on and
//!    the obligation, which the operation left stale, and read the obligation's health as of
//!    the slot ([`Refresh::health`]).
//!
//! A deposit or a repayment stops after step 3: it reads nothing after. The client sends no
//! refresh of its own either way, since every operation refreshes before it runs.

use ballast_math::LendingHealth;
use pinocchio::account_info::AccountInfo;
use pinocchio::program_error::ProgramError;

use super::accounts::{Collateral, Debt, Owner, Programs, Refresh, Side};
use super::{KaminoConfig, PriceChecks, cpi};
use crate::error::BallastError;
use crate::token::{self, Flow};
use crate::venues::lending::{Operation, Outcome};

/// Runs `operation` of `amount` on the obligation of the Ballast account `ballast`, pinned in
/// `config`. `accounts` are [`Programs`], [`Refresh`], then [`Collateral`] for a deposit or a
/// withdrawal, [`Debt`] for a borrow or a repayment.
///
/// `amount` is what klend takes: base units of the collateral token for a deposit, of the
/// reserve's collateral receipts for a withdrawal, of the debt token for a borrow or a
/// repayment. `u64::MAX` withdraws or repays everything.
///
/// # Errors
/// - [`BallastError::WrongAccountCount`] unless `accounts` hold the groups exactly;
/// - an error of [`Owner::new`], [`Programs::new`], [`Refresh::new`], [`Collateral::new`] or
///   [`Debt::new`], before anything is sent;
/// - what klend returns;
/// - [`BallastError::UnexpectedBalance`] if the token account's balance moved the other way;
/// - after a withdrawal or a borrow, an error of [`health_after`].
pub fn operate(
    config: &KaminoConfig,
    operation: Operation,
    ballast: &AccountInfo,
    accounts: &[AccountInfo],
    amount: u64,
    slot: u64,
) -> Result<Outcome, ProgramError> {
    let owner = Owner::new(ballast)?;
    let (programs, rest) = accounts
        .split_at_checked(Programs::LEN)
        .ok_or(BallastError::WrongAccountCount)?;
    let (refresh, group) = rest
        .split_at_checked(Refresh::LEN)
        .ok_or(BallastError::WrongAccountCount)?;
    let programs = Programs::new(programs)?;
    let refresh = Refresh::new(refresh, config)?;
    match operation {
        Operation::DepositCollateral => {
            let collateral = Collateral::new(group, &refresh, &owner)?;
            let moved = token::measure(collateral.token_account, Flow::Out, || {
                cpi::refresh(&refresh)?;
                cpi::deposit(&programs, &refresh, &collateral, &owner, amount)
            })?;
            Ok(Outcome {
                mint: *collateral.liquidity_mint.key(),
                amount: moved,
                health: None,
            })
        }
        Operation::WithdrawCollateral => {
            let collateral = Collateral::new(group, &refresh, &owner)?;
            let moved = token::measure(collateral.token_account, Flow::In, || {
                cpi::refresh(&refresh)?;
                cpi::withdraw(&programs, &refresh, &collateral, &owner, amount)
            })?;
            Ok(Outcome {
                mint: *collateral.liquidity_mint.key(),
                amount: moved,
                health: health_after(&refresh, Side::Collateral, slot)?,
            })
        }
        Operation::Borrow => {
            let debt = Debt::new(group, &refresh, &owner)?;
            let moved = token::measure(debt.token_account, Flow::In, || {
                cpi::refresh(&refresh)?;
                cpi::borrow(&programs, &refresh, &debt, &owner, amount)
            })?;
            Ok(Outcome {
                mint: *debt.liquidity_mint.key(),
                amount: moved,
                health: health_after(&refresh, Side::Debt, slot)?,
            })
        }
        Operation::Repay => {
            let debt = Debt::new(group, &refresh, &owner)?;
            let moved = token::measure(debt.token_account, Flow::Out, || {
                cpi::refresh(&refresh)?;
                cpi::repay(&programs, &refresh, &debt, &owner, amount)
            })?;
            Ok(Outcome {
                mint: *debt.liquidity_mint.key(),
                amount: moved,
                health: None,
            })
        }
    }
}

/// The obligation's health after an operation on the reserve of `side`: that reserve and the
/// obligation refreshed again, since the operation marked both stale, and the obligation read
/// as of `slot`. `None` if klend closed the obligation: a withdrawal of everything with no debt
/// leaves nothing at risk.
///
/// With debt, the prices must have passed every check, as klend requires to borrow and to
/// withdraw collateral then. Without debt, the envelope holds at any price, and klend lets
/// collateral out without the checks: an oracle that fails one must not lock the owner's
/// collateral in, so none is required.
///
/// # Errors
/// What klend returns; an error of [`Refresh::positions`] or [`Refresh::health`]:
/// [`super::KaminoError::ObligationStale`] or [`super::KaminoError::PriceChecksMissing`] if the
/// obligation is not fresh as required.
fn health_after(
    refresh: &Refresh<'_>,
    side: Side,
    slot: u64,
) -> Result<Option<LendingHealth>, ProgramError> {
    if refresh.obligation_closed() {
        return Ok(None);
    }
    cpi::refresh_reserve(refresh, side)?;
    cpi::refresh_obligation(refresh)?;
    let required = if refresh.positions()?.borrow.is_some() {
        PriceChecks::ALL
    } else {
        PriceChecks::NONE
    };
    refresh.health(slot, required).map(Some)
}
