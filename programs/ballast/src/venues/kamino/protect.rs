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
    /// Returns what left the token account.
    ///
    /// # Errors
    /// - what klend returns;
    /// - an error of [`Refresh::positions`];
    /// - [`BallastError::UnexpectedBalance`] if the token account's balance rose.
    pub fn repay_if_owed(&self, amount: u64) -> Result<u64, ProgramError> {
        if amount == 0 || self.refresh.obligation_closed() {
            return Ok(0);
        }
        cpi::refresh(&self.refresh)?;
        let owed = self
            .refresh
            .positions()?
            .borrow
            .is_some_and(|borrow| borrow.borrowed_amount_sf > 0);
        if !owed {
            return Ok(0);
        }
        self.send(amount)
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
