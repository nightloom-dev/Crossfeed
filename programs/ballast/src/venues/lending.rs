//! The lending role (ADR 0006): what the core asks of the lending venue, whichever venue the
//! account's lending slot holds.
//!
//! The core names an operation and passes the venue's accounts for it; this layer reads the
//! slot's kind and calls that venue's adapter. Kamino is the only lending venue, so the match
//! has one arm. A second lending venue adds an arm here and an account list to each lending
//! instruction (ADR 0008); the core does not change.
//!
//! The role is plain functions and types, not a `LendingVenue` trait: with one venue per role,
//! a trait would have one implementation, called through this same match.
//!
//! An autopilot instruction holds the venue as a [`Session`] (ADR 0009): its accounts checked
//! once, read for the decision, then acted on without a second refresh.

use ballast_math::{LendingBand, LendingHealth};
use pinocchio::account_info::AccountInfo;
use pinocchio::program_error::ProgramError;
use pinocchio::pubkey::Pubkey;

use super::kamino::{self, KaminoConfig};
use crate::clock::Now;
use crate::error::BallastError;
use crate::state::{BallastAccount, VenueKind};

/// An operation of the lending role.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Operation {
    /// The account's collateral token goes to the venue, as collateral.
    DepositCollateral,
    /// Collateral comes back to the account's token account.
    WithdrawCollateral,
    /// The venue lends the account its debt token.
    Borrow,
    /// The account pays debt back.
    Repay,
}

impl Operation {
    /// Whether the operation can add risk. The venue then reads its health after the
    /// operation, and the instruction checks the lending envelope on it (ADR 0008). A deposit
    /// or a repayment only takes risk away.
    #[must_use]
    pub const fn adds_risk(self) -> bool {
        matches!(self, Self::WithdrawCollateral | Self::Borrow)
    }
}

/// What an operation did.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Outcome {
    /// The mint of the token that moved: the collateral token for a deposit or a withdrawal,
    /// the debt token for a borrow or a repayment.
    pub mint: Pubkey,
    /// What moved, in base units of `mint`, as the balance of the account's token account
    /// changed.
    pub amount: u64,
    /// The venue's health after an operation that can add risk. `None` after one that only
    /// takes risk away, and after one that left the venue holding nothing of the account's.
    pub health: Option<LendingHealth>,
}

/// What a borrow by an autopilot instruction did (ADR 0009).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Borrowed {
    /// What the venue was asked to lend, in base units of USDC: the decision's amount, or the
    /// least above it the venue lends.
    pub asked: u64,
    /// What reached the account's token account, as its balance changed.
    pub received: u64,
    /// The venue's health for a decision after the borrow, read as before it.
    pub health: LendingHealth,
}

/// What a repayment by an autopilot instruction did (ADR 0009).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Repaid {
    /// What left the account's token account, in base units of USDC: no more than the debt.
    pub repaid: u64,
    /// The venue's health for a decision after the repayment, read as before it.
    pub health: LendingHealth,
}

/// The lending venue an account's lending slot holds, with its configuration copied out of the
/// account, so that no borrow of the account is held while the venue runs.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Venue {
    /// Kamino Lend.
    Kamino(KaminoConfig),
}

impl Venue {
    /// The venue in the lending slot of `account`.
    ///
    /// # Errors
    /// - [`BallastError::VenueNotOpen`] if the slot is empty;
    /// - [`BallastError::WrongVenue`] if it holds a venue that does not lend;
    /// - [`BallastError::UnknownVenue`] or [`BallastError::UnsupportedVenueConfig`] if this
    ///   program cannot read it.
    pub fn of(account: &BallastAccount) -> Result<Self, BallastError> {
        match account.lending.kind()? {
            Some(VenueKind::Kamino) => Ok(Self::Kamino(*account.venue::<KaminoConfig>()?)),
            Some(VenueKind::Phoenix) => Err(BallastError::WrongVenue),
            None => Err(BallastError::VenueNotOpen),
        }
    }

    /// Runs `operation` of `amount` for the Ballast account `ballast`, with `accounts`, the
    /// venue's accounts of the operation in the order its adapter documents. Health is read
    /// only as of `slot`, the current one.
    ///
    /// # Errors
    /// The adapter's: an account it refuses, the venue's own refusal, or health that is not
    /// fresh.
    pub fn operate(
        &self,
        operation: Operation,
        ballast: &AccountInfo,
        accounts: &[AccountInfo],
        amount: u64,
        slot: u64,
    ) -> Result<Outcome, ProgramError> {
        match self {
            Self::Kamino(config) => {
                kamino::ops::operate(config, operation, ballast, accounts, amount, slot)
            }
        }
    }

    /// The venue's accounts an autopilot instruction holds, checked: Kamino's
    /// [`kamino::protect::ACCOUNTS`].
    ///
    /// # Errors
    /// The adapter's: an account it refuses.
    pub fn session<'a>(&self, accounts: &'a [AccountInfo]) -> Result<Session<'a>, ProgramError> {
        match self {
            Self::Kamino(config) => Ok(Session::Kamino(kamino::protect::Lending::new(
                config, accounts,
            )?)),
        }
    }
}

/// The lending venue as an autopilot instruction holds it (ADR 0009).
#[derive(Clone, Copy, Debug)]
pub enum Session<'a> {
    /// Kamino Lend.
    Kamino(kamino::protect::Lending<'a>),
}

impl<'a> Session<'a> {
    /// The instructions sysvar among the venue's accounts, checked by its address: what the
    /// composition guard reads ([`crate::guard`]).
    #[must_use]
    pub const fn instructions_sysvar(&self) -> &'a AccountInfo {
        match self {
            Self::Kamino(lending) => lending.instructions_sysvar(),
        }
    }

    /// The venue's health for a decision, read in the instruction as of `now`, in base units
    /// of USDC: no position where liquidators could not act on the venue's prices, and a room
    /// to borrow of what the venue would really lend under `band` (ADR 0009).
    ///
    /// # Errors
    /// The adapter's: the venue's refusal, or a health that is not fresh.
    pub fn decision_health(
        &self,
        now: Now,
        band: &LendingBand,
    ) -> Result<LendingHealth, ProgramError> {
        match self {
            Self::Kamino(lending) => lending.decision_health(now, band),
        }
    }

    /// Borrows at least `amount` of USDC into the Ballast account `ballast`'s token account
    /// among `accounts`, on what the decision's read left, and reads the venue's health for a
    /// decision after the borrow, as of `now` under `band`. `accounts` are the venue's for a
    /// borrow: Kamino's [`kamino::accounts::Debt`].
    ///
    /// # Errors
    /// The adapter's: an account it refuses, the venue's own refusal, or a health it cannot
    /// read after.
    pub fn borrow(
        &self,
        ballast: &AccountInfo,
        accounts: &[AccountInfo],
        amount: u64,
        now: Now,
        band: &LendingBand,
    ) -> Result<Borrowed, ProgramError> {
        match self {
            Self::Kamino(lending) => lending.borrow(ballast, accounts, amount, now, band),
        }
    }

    /// The venue's accounts of a repayment from the Ballast account `ballast`'s USDC token
    /// account among `accounts`, checked before the instruction sends anything: Kamino's
    /// [`kamino::accounts::Debt`].
    ///
    /// # Errors
    /// The adapter's: an account it refuses.
    pub fn repayment<'b>(
        &self,
        ballast: &'b AccountInfo,
        accounts: &'b [AccountInfo],
    ) -> Result<Repayment<'b>, ProgramError>
    where
        'a: 'b,
    {
        match self {
            Self::Kamino(lending) => Ok(Repayment::Kamino(lending.repayment(ballast, accounts)?)),
        }
    }
}

/// The lending venue's accounts of a repayment by an autopilot instruction, checked
/// ([`Session::repayment`]).
#[derive(Clone, Copy, Debug)]
pub enum Repayment<'a> {
    /// Kamino Lend.
    Kamino(kamino::protect::Repayment<'a>),
}

impl Repayment<'_> {
    /// Repays up to `amount` of the debt, on what the decision's read left, and reads the
    /// venue's health for a decision after the repayment, as of `now` under `band`.
    ///
    /// # Errors
    /// The adapter's: the venue's own refusal, or a health it cannot read after.
    pub fn repay(&self, amount: u64, now: Now, band: &LendingBand) -> Result<Repaid, ProgramError> {
        match self {
            Self::Kamino(repayment) => repayment.repay(amount, now, band),
        }
    }

    /// Repays up to `amount` of whatever debt the account owes, for an instruction that took
    /// no decision: nothing if it owes none, or if the venue holds no position of the
    /// account's. Where `amount` would leave less debt than the venue lets a repayment leave,
    /// the whole debt if the token account holds it, or less. Returns what left the token
    /// account.
    ///
    /// # Errors
    /// The adapter's: the venue's own refusal.
    pub fn repay_if_owed(&self, amount: u64) -> Result<u64, ProgramError> {
        match self {
            Self::Kamino(repayment) => repayment.repay_if_owed(amount),
        }
    }
}

#[cfg(test)]
mod tests {
    use bytemuck::Zeroable;

    use super::*;
    use crate::venues::phoenix::{PhoenixConfig, PhoenixMarket};

    fn kamino() -> KaminoConfig {
        KaminoConfig::new([1; 32], [2; 32], [3; 32], [4; 32])
    }

    #[test]
    fn only_withdrawals_and_borrows_add_risk() {
        assert!(!Operation::DepositCollateral.adds_risk());
        assert!(Operation::WithdrawCollateral.adds_risk());
        assert!(Operation::Borrow.adds_risk());
        assert!(!Operation::Repay.adds_risk());
    }

    #[test]
    fn the_venue_is_the_one_in_the_lending_slot() {
        let mut account = BallastAccount::zeroed();
        assert_eq!(Venue::of(&account), Err(BallastError::VenueNotOpen));
        // The trading venue goes to its own slot, and leaves the lending slot empty.
        let market = PhoenixMarket::new([5; 32], [6; 32], 0);
        account
            .open_venue(&PhoenixConfig::new([7; 32], &[market]).unwrap())
            .unwrap();
        assert_eq!(Venue::of(&account), Err(BallastError::VenueNotOpen));
        account.open_venue(&kamino()).unwrap();
        assert_eq!(Venue::of(&account), Ok(Venue::Kamino(kamino())));
    }

    #[test]
    fn a_lending_slot_this_program_cannot_read_is_refused() {
        let mut account = BallastAccount::zeroed();
        account.open_venue(&kamino()).unwrap();
        let mut unknown = account;
        unknown.lending.kind = 7;
        assert_eq!(Venue::of(&unknown), Err(BallastError::UnknownVenue));
        // A trading venue's kind in the lending slot: not something this program writes.
        let mut trading = account;
        trading.lending.kind = VenueKind::Phoenix as u8;
        assert_eq!(Venue::of(&trading), Err(BallastError::WrongVenue));
        let mut newer = account;
        newer.lending.config_version = 2;
        assert_eq!(Venue::of(&newer), Err(BallastError::UnsupportedVenueConfig));
    }
}
