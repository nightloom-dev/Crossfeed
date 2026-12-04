//! SPL Token as this program uses it: the balance of the account's token accounts, and the
//! instructions it sends.
//!
//! The instructions are `Transfer`, from the account's token accounts to the owner's, and
//! `CloseAccount`, of the account's token accounts with the rent going to the owner (ADR 0008).
//! They are the token half of the only paths value takes out of the account (invariant 2).
//!
//! The data is what SPL Token decodes: the instruction's index as one byte, then its fields,
//! integers little-endian. SPL Token's instruction layouts never change; the tests pin these
//! two against SPL Token's documented bytes.
//!
//! What a venue operation moved is measured, not assumed: the balance of the account's token
//! account is read before and after the call ([`measure`]). A venue's fee, its rounding, or an
//! amount of "all" is what the venue did, not what the instruction asked.

use core::ops::Range;

use pinocchio::ProgramResult;
use pinocchio::account_info::AccountInfo;
use pinocchio::program_error::ProgramError;
use pinocchio::pubkey::Pubkey;
use pinocchio_pubkey::pubkey;

use crate::buffer::write;
use crate::env::Env;
use crate::error::BallastError;
use crate::instruction::AccountSpec;
use crate::system::Flags;

/// SPL Token's address. Only SPL Token is supported, not Token-2022 (ADR 0008).
pub const ID: Pubkey = pubkey!("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA");

/// SPL Token, as an instruction that calls it takes it.
pub const PROGRAM: AccountSpec = AccountSpec::new("token_program", "SPL Token").at(ID);

/// The associated token account program: the account of a wallet for a mint, at the address
/// it derives from both.
pub const ASSOCIATED_TOKEN_ID: Pubkey = pubkey!("ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL");

/// The size of an SPL Token account.
pub const ACCOUNT_LEN: usize = 165;

/// Where an SPL Token account keeps its mint.
pub const MINT: Range<usize> = 0..32;

/// Where an SPL Token account keeps its balance, a `u64`.
pub const AMOUNT: Range<usize> = 64..72;
const _: () = assert!(AMOUNT.end <= ACCOUNT_LEN);

/// Bytes of the longest instruction, `Transfer`: index and amount.
pub const MAX_DATA_LEN: usize = 9;

const CHANGES: Flags = Flags {
    writable: true,
    signer: false,
};
const SIGNS: Flags = Flags {
    writable: false,
    signer: true,
};

/// The balance of `info`, a token account the instruction's checks accepted.
///
/// # Errors
/// [`BallastError::WrongTokenAccount`] if the account is too short to be one; a borrow error
/// if its data is borrowed mutably.
pub fn balance(info: &AccountInfo) -> Result<u64, ProgramError> {
    let data = info.try_borrow_data()?;
    data.get(AMOUNT)
        .and_then(|amount| amount.try_into().ok())
        .map(u64::from_le_bytes)
        .ok_or_else(|| BallastError::WrongTokenAccount.into())
}

/// Checks that `info`, a token account of `wallet` that the instruction's checks accepted, is
/// the wallet's associated token account of its mint: at the address the associated token
/// account program derives from the wallet, SPL Token and the mint.
///
/// # Errors
/// [`BallastError::WrongAddress`] if it is at another address;
/// [`BallastError::WrongTokenAccount`] if it is too short to be a token account; a borrow
/// error if its data is borrowed mutably.
pub fn require_associated(
    info: &AccountInfo,
    wallet: &Pubkey,
    env: &impl Env,
) -> Result<(), ProgramError> {
    let mint: Pubkey = info
        .try_borrow_data()?
        .get(MINT)
        .and_then(|bytes| bytes.try_into().ok())
        .ok_or(BallastError::WrongTokenAccount)?;
    match env.find_program_address(&[wallet, &ID, &mint], &ASSOCIATED_TOKEN_ID) {
        Some((address, _)) if &address == info.key() => Ok(()),
        _ => Err(BallastError::WrongAddress.into()),
    }
}

/// Which way an operation moves the tokens of one of the account's token accounts.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Flow {
    /// Out of the token account: a deposit to a venue, a repayment.
    Out,
    /// Into the token account: a withdrawal from a venue, a borrow.
    In,
}

impl Flow {
    /// What moved, from the balance `before` and `after` the operation.
    ///
    /// # Errors
    /// [`BallastError::UnexpectedBalance`] if the balance moved the other way.
    pub const fn moved(self, before: u64, after: u64) -> Result<u64, BallastError> {
        let moved = match self {
            Self::Out => before.checked_sub(after),
            Self::In => after.checked_sub(before),
        };
        match moved {
            Some(moved) => Ok(moved),
            None => Err(BallastError::UnexpectedBalance),
        }
    }
}

/// Runs `operation`, which moves tokens through `account` the way `flow` says, and returns
/// what moved, as the account's balance changed.
///
/// # Errors
/// The operation's error; [`BallastError::UnexpectedBalance`] if the balance moved the other
/// way; an error of [`balance`].
pub fn measure(
    account: &AccountInfo,
    flow: Flow,
    operation: impl FnOnce() -> ProgramResult,
) -> Result<u64, ProgramError> {
    let before = balance(account)?;
    operation()?;
    let after = balance(account)?;
    Ok(flow.moved(before, after)?)
}

/// An SPL Token instruction. Each takes three accounts: the account it acts on, the account
/// that receives, and the owner of the first, which signs.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum TokenCall {
    /// Moves `amount` base units from the first account to the second, of the same mint.
    Transfer {
        /// Base units moved.
        amount: u64,
    },
    /// Closes the first account, which must hold no tokens, and sends its lamports to the
    /// second.
    CloseAccount,
}

impl TokenCall {
    /// The instruction data, at the start of a buffer as long as the longest instruction, and
    /// its length.
    #[must_use]
    pub fn data(&self) -> ([u8; MAX_DATA_LEN], usize) {
        let mut data = [0; MAX_DATA_LEN];
        let len = match self {
            Self::Transfer { amount } => write(&mut data, &[&[3], &amount.to_le_bytes()]),
            Self::CloseAccount => write(&mut data, &[&[9]]),
        };
        (data, len)
    }

    /// How the instruction takes each of its accounts, in order.
    #[must_use]
    pub const fn flags(&self) -> &'static [Flags; 3] {
        &[CHANGES, CHANGES, SIGNS]
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_data_is_spl_tokens() {
        // `TokenInstruction::Transfer` is index 3 with a `u64` amount, `CloseAccount` index 9
        // with no field (`spl-token`'s `instruction.rs`).
        let (data, len) = TokenCall::Transfer {
            amount: 0x0102_0304_0506_0708,
        }
        .data();
        assert_eq!(data[..len], [3, 8, 7, 6, 5, 4, 3, 2, 1]);
        let (data, len) = TokenCall::CloseAccount.data();
        assert_eq!(data[..len], [9]);
    }

    #[test]
    fn both_change_two_accounts_and_the_third_signs() {
        for call in [TokenCall::Transfer { amount: 1 }, TokenCall::CloseAccount] {
            assert_eq!(call.flags(), &[CHANGES, CHANGES, SIGNS]);
        }
    }

    #[test]
    fn what_moved_is_the_change_of_the_balance_the_way_the_operation_moves() {
        assert_eq!(Flow::Out.moved(100, 30), Ok(70));
        assert_eq!(Flow::In.moved(30, 100), Ok(70));
        assert_eq!(Flow::Out.moved(5, 5), Ok(0));
        assert_eq!(Flow::In.moved(5, 5), Ok(0));
        assert_eq!(
            Flow::Out.moved(0, u64::MAX),
            Err(BallastError::UnexpectedBalance)
        );
        assert_eq!(
            Flow::In.moved(u64::MAX, 0),
            Err(BallastError::UnexpectedBalance)
        );
        assert_eq!(Flow::Out.moved(u64::MAX, 0), Ok(u64::MAX));
    }

    #[test]
    fn the_balance_is_where_spl_token_keeps_it() {
        // `spl_token::state::Account`: mint (32), owner (32), amount (`u64`).
        assert_eq!(AMOUNT, 64..72);
    }

    #[test]
    fn the_address_is_spl_tokens() {
        assert_eq!(ID, crate::venues::kamino::TOKEN_PROGRAM_ID);
        assert_eq!(ID, crate::venues::phoenix::address::SPL_TOKEN);
    }
}
