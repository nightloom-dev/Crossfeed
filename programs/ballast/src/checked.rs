//! The account-check layer. Every account an instruction reads, changes or passes on is checked
//! here, and instructions work with the checked types, not with raw `AccountInfo` (ADR 0004).
//!
//! Each type states what was checked when it was made. A value of the type is the proof.

use pinocchio::ProgramResult;
use pinocchio::account_info::{AccountInfo, Ref, RefMut};
use pinocchio::program_error::ProgramError;
use pinocchio::pubkey::Pubkey;

use crate::env::Env;
use crate::error::BallastError;
use crate::events::{self, Event};
use crate::state::{BallastAccount, DISCRIMINATOR, VERSION};
use crate::system;

/// Splits an instruction's accounts into exactly `N`.
///
/// # Errors
/// [`BallastError::WrongAccountCount`] if there are more or fewer: an instruction never ignores
/// an account it was given.
pub fn exactly<const N: usize>(
    accounts: &[AccountInfo],
) -> Result<&[AccountInfo; N], BallastError> {
    accounts
        .try_into()
        .map_err(|_| BallastError::WrongAccountCount)
}

/// Checks that `info` is the program at `id`, which the instruction calls.
///
/// # Errors
/// [`BallastError::WrongAddress`].
pub fn program(info: &AccountInfo, id: &Pubkey) -> Result<(), BallastError> {
    if info.key() != id {
        return Err(BallastError::WrongAddress);
    }
    Ok(())
}

/// An account that signed the transaction.
#[derive(Clone, Copy)]
pub struct Signer<'a> {
    info: &'a AccountInfo,
}

impl<'a> Signer<'a> {
    /// Checks that `info` signed.
    ///
    /// # Errors
    /// [`BallastError::MissingSignature`].
    pub fn new(info: &'a AccountInfo) -> Result<Self, BallastError> {
        if !info.is_signer() {
            return Err(BallastError::MissingSignature);
        }
        Ok(Self { info })
    }

    /// Checks that `info` signed and is writable, so it can pay.
    ///
    /// # Errors
    /// [`BallastError::MissingSignature`] or [`BallastError::NotWritable`].
    pub fn paying(info: &'a AccountInfo) -> Result<Self, BallastError> {
        let signer = Self::new(info)?;
        if !info.is_writable() {
            return Err(BallastError::NotWritable);
        }
        Ok(signer)
    }

    /// The signer's address.
    #[must_use]
    pub fn key(&self) -> &'a Pubkey {
        self.info.key()
    }

    /// The signer's account, to pass on in a CPI.
    #[must_use]
    pub fn info(&self) -> &'a AccountInfo {
        self.info
    }
}

/// An account this program is about to create: at the address the instruction derived,
/// writable, and not created yet — owned by the System program, without data. It may hold
/// lamports: anyone can send lamports to an address before it exists.
#[derive(Clone, Copy)]
pub struct Uncreated<'a> {
    info: &'a AccountInfo,
}

impl<'a> Uncreated<'a> {
    /// Checks `info` before creating it at `address`.
    ///
    /// # Errors
    /// [`BallastError::WrongAddress`], [`BallastError::NotWritable`] or
    /// [`BallastError::AccountAlreadyExists`].
    pub fn new(info: &'a AccountInfo, address: &Pubkey) -> Result<Self, BallastError> {
        if info.key() != address {
            return Err(BallastError::WrongAddress);
        }
        if !info.is_writable() {
            return Err(BallastError::NotWritable);
        }
        if !info.is_owned_by(&system::ID) || !info.data_is_empty() {
            return Err(BallastError::AccountAlreadyExists);
        }
        Ok(Self { info })
    }

    /// The account, to pass on in a CPI.
    #[must_use]
    pub fn info(&self) -> &'a AccountInfo {
        self.info
    }

    /// Lamports the account holds before it is created.
    #[must_use]
    pub fn lamports(&self) -> u64 {
        self.info.lamports()
    }

    /// Writes `state` into the account once the System program has created it for this
    /// program: owned by it, [`BallastAccount::LEN`] bytes, all zero.
    ///
    /// # Errors
    /// [`BallastError::WrongAccountOwner`], [`BallastError::WrongAccountType`] or
    /// [`BallastError::AccountAlreadyExists`] if the account is not as created; a borrow error
    /// if its data is borrowed.
    pub fn initialize(self, state: &BallastAccount) -> Result<Ballast<'a>, ProgramError> {
        if !self.info.is_owned_by(&crate::ID) {
            return Err(BallastError::WrongAccountOwner.into());
        }
        {
            let mut data = self.info.try_borrow_mut_data()?;
            let data: &mut [u8; BallastAccount::LEN] = (&mut *data)
                .try_into()
                .map_err(|_| BallastError::WrongAccountType)?;
            if data.iter().any(|&byte| byte != 0) {
                return Err(BallastError::AccountAlreadyExists.into());
            }
            *data = bytemuck::must_cast(*state);
        }
        Ballast::writable(self.info)
    }
}

/// A Ballast account: owned by this program, with the Ballast discriminator, the layout
/// version this program knows, and its exact size.
///
/// The address is not derived again here. Only this program writes accounts it owns, and it
/// creates a Ballast account only at the PDA of the account's own seeds. A wrong address
/// could not sign for the account's venue positions either: the runtime checks the seeds
/// of every signed CPI.
#[derive(Clone, Copy)]
pub struct Ballast<'a> {
    info: &'a AccountInfo,
}

impl<'a> Ballast<'a> {
    /// A Ballast account the instruction reads.
    ///
    /// # Errors
    /// [`BallastError::WrongAccountOwner`], [`BallastError::WrongAccountType`] or
    /// [`BallastError::UnsupportedAccountVersion`]; a borrow error if the data is borrowed.
    pub fn readable(info: &'a AccountInfo) -> Result<Self, ProgramError> {
        if !info.is_owned_by(&crate::ID) {
            return Err(BallastError::WrongAccountOwner.into());
        }
        let data = info.try_borrow_data()?;
        if data.len() != BallastAccount::LEN
            || data.get(..DISCRIMINATOR.len()) != Some(&DISCRIMINATOR)
        {
            return Err(BallastError::WrongAccountType.into());
        }
        if data.get(DISCRIMINATOR.len()) != Some(&VERSION) {
            return Err(BallastError::UnsupportedAccountVersion.into());
        }
        Ok(Self { info })
    }

    /// A Ballast account the instruction changes: readable, and passed writable.
    ///
    /// # Errors
    /// [`BallastError::NotWritable`], or an error of [`Self::readable`].
    pub fn writable(info: &'a AccountInfo) -> Result<Self, ProgramError> {
        if !info.is_writable() {
            return Err(BallastError::NotWritable.into());
        }
        Self::readable(info)
    }

    /// Checks that `owner` is the account's owner.
    ///
    /// # Errors
    /// [`BallastError::NotTheOwner`].
    pub fn owned_by(self, owner: &Signer<'_>) -> Result<Self, ProgramError> {
        if self.read()?.owner != *owner.key() {
            return Err(BallastError::NotTheOwner.into());
        }
        Ok(self)
    }

    /// The account's address.
    #[must_use]
    pub fn key(&self) -> &'a Pubkey {
        self.info.key()
    }

    /// Borrows the account's state.
    ///
    /// # Errors
    /// A borrow error if the data is borrowed mutably.
    pub fn read(&self) -> Result<Ref<'a, BallastAccount>, ProgramError> {
        Ref::try_map(self.info.try_borrow_data()?, bytemuck::try_from_bytes)
            .map_err(|_| BallastError::WrongAccountType.into())
    }

    /// Borrows the account's state to change it.
    ///
    /// # Errors
    /// [`BallastError::NotWritable`] if the account was checked only as readable; a borrow
    /// error if the data is borrowed.
    pub fn write(&self) -> Result<RefMut<'a, BallastAccount>, ProgramError> {
        if !self.info.is_writable() {
            return Err(BallastError::NotWritable.into());
        }
        RefMut::try_map(
            self.info.try_borrow_mut_data()?,
            bytemuck::try_from_bytes_mut,
        )
        .map_err(|_| BallastError::WrongAccountType.into())
    }
}

/// The accounts an instruction emits its event with: the event authority, which signs the
/// event, and this program, which the runtime looks for among the instruction's accounts to
/// call it (ADR 0005).
#[derive(Clone, Copy)]
pub struct Emitter<'a> {
    authority: &'a AccountInfo,
}

impl<'a> Emitter<'a> {
    /// Checks that `authority` is [`events::AUTHORITY`] and `program` is this program.
    ///
    /// # Errors
    /// [`BallastError::WrongAddress`].
    pub fn new(authority: &'a AccountInfo, program: &AccountInfo) -> Result<Self, BallastError> {
        if authority.key() != &events::AUTHORITY {
            return Err(BallastError::WrongAddress);
        }
        self::program(program, &crate::ID)?;
        Ok(Self { authority })
    }

    /// Emits `event`. An instruction does this as its last step, so an event is emitted only
    /// for what happened.
    ///
    /// # Errors
    /// The call failed.
    pub fn emit<E: Event>(&self, event: &E, env: &impl Env) -> ProgramResult {
        let (data, len) = events::data(event);
        let data = data
            .get(..len)
            .ok_or(ProgramError::InvalidInstructionData)?;
        env.emit_event(data, self.authority)
    }
}

/// Checks the event path's only account: the event authority, signing. Only this program can
/// sign as the authority, and only in a call it makes itself.
///
/// # Errors
/// [`BallastError::WrongAddress`] or [`BallastError::MissingSignature`].
pub fn signing_event_authority(info: &AccountInfo) -> Result<(), BallastError> {
    if info.key() != &events::AUTHORITY {
        return Err(BallastError::WrongAddress);
    }
    Signer::new(info)?;
    Ok(())
}
