//! Token accounts on the fork. A test gives an owner tokens by setting the balance of its
//! associated token account, as if they were minted to it.
//!
//! The fork sets accounts of SPL Token and of Token-2022 mints without extensions: the
//! two share these layouts.

use std::ops::Range;

use crate::{Account, Address, Fork, ForkError};

const TOKEN_PROGRAM: Address =
    Address::from_str_const("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA");
const TOKEN_2022_PROGRAM: Address =
    Address::from_str_const("TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb");
/// It derives each owner's token account for a mint.
const ASSOCIATED_TOKEN_PROGRAM: Address =
    Address::from_str_const("ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL");

/// A mint: its authority (an optional key), supply, decimals, whether it is initialized,
/// and its freeze authority.
const MINT_LEN: usize = 82;
const SUPPLY: Range<usize> = 36..44;
const MINT_INITIALIZED_AT: usize = 45;

/// A token account: its mint, owner and balance, an optional delegate, its state, whether
/// it holds native SOL (an optional amount), what the delegate may spend, and an optional
/// close authority.
const ACCOUNT_LEN: usize = 165;
const ACCOUNT_MINT: Range<usize> = 0..32;
const ACCOUNT_OWNER: Range<usize> = 32..64;
const AMOUNT: Range<usize> = 64..72;
const STATE_AT: usize = 108;
const INITIALIZED: u8 = 1;
const NATIVE_TAG: Range<usize> = 109..113;

impl Fork {
    /// The associated token account of `owner` for `mint`, whether or not it exists.
    ///
    /// # Errors
    ///
    /// [`ForkError::Unsupported`] if `mint` is not a mint the fork can set accounts of.
    pub fn token_account(&self, owner: &Address, mint: &Address) -> Result<Address, ForkError> {
        let (program, _) = self.mint(mint)?;
        Ok(associated_token_account(owner, mint, &program))
    }

    /// How much of `mint` `owner` holds in its associated token account: zero if it has
    /// none.
    ///
    /// # Errors
    ///
    /// [`ForkError::Unsupported`] if `mint` is not a mint the fork can set accounts of,
    /// and [`ForkError::Layout`] if the account is not a token account of `owner` for it.
    pub fn token_balance(&self, owner: &Address, mint: &Address) -> Result<u64, ForkError> {
        let (program, _) = self.mint(mint)?;
        let address = associated_token_account(owner, mint, &program);
        self.account(&address).map_or(Ok(0), |account| {
            check_token_account(&address, &account, &program, mint, owner)?;
            read_u64(&address, &account.data, AMOUNT)
        })
    }

    /// How much the token account at `address` holds, whoever owns it and whatever its mint:
    /// a venue's vault, say.
    ///
    /// # Errors
    ///
    /// [`ForkError::Layout`] if no initialized token account of SPL Token or Token-2022 is
    /// there.
    pub fn token_amount(&self, address: &Address) -> Result<u64, ForkError> {
        let account = self.account(address).ok_or_else(|| ForkError::Layout {
            account: address.to_string(),
            reason: "does not exist".to_owned(),
        })?;
        token_amount(address, &account)
    }

    /// Sets how much of `mint` `owner` holds in its associated token account, which is
    /// created if missing. The mint's supply changes by the difference, as if the tokens
    /// were minted or burned.
    ///
    /// # Errors
    ///
    /// [`ForkError::Unsupported`] if `mint` is not a mint the fork can set accounts of,
    /// [`ForkError::Layout`] if the account exists but is not a token account of `owner`
    /// for it, and [`ForkError::OutOfRange`] if the supply would overflow.
    pub fn set_token_balance(
        &mut self,
        owner: &Address,
        mint: &Address,
        amount: u64,
    ) -> Result<Address, ForkError> {
        let (program, mut mint_account) = self.mint(mint)?;
        let address = associated_token_account(owner, mint, &program);
        let mut account = match self.account(&address) {
            Some(account) => {
                check_token_account(&address, &account, &program, mint, owner)?;
                account
            }
            None => self.new_token_account(&program, mint, owner),
        };

        let held = read_u64(&address, &account.data, AMOUNT)?;
        let supply = read_u64(mint, &mint_account.data, SUPPLY)?
            .checked_sub(held)
            .and_then(|rest| rest.checked_add(amount))
            .ok_or_else(|| ForkError::OutOfRange(format!("the supply of {mint}")))?;
        write_u64(mint, &mut mint_account.data, SUPPLY, supply)?;
        write_u64(&address, &mut account.data, AMOUNT, amount)?;
        self.set_account(*mint, mint_account)?;
        self.set_account(address, account)?;
        Ok(address)
    }

    /// The associated token account of `owner` for `mint`, created empty if missing.
    pub(crate) fn ensure_token_account(
        &mut self,
        owner: &Address,
        mint: &Address,
    ) -> Result<Address, ForkError> {
        let (program, _) = self.mint(mint)?;
        let address = associated_token_account(owner, mint, &program);
        if let Some(account) = self.account(&address) {
            check_token_account(&address, &account, &program, mint, owner)?;
        } else {
            let account = self.new_token_account(&program, mint, owner);
            self.set_account(address, account)?;
        }
        Ok(address)
    }

    /// Creates an empty token account of `owner` for `mint` at `address`: one that is not the
    /// owner's associated token account, as anyone can create for any owner.
    ///
    /// # Errors
    ///
    /// [`ForkError::Unsupported`] if `mint` is not a mint the fork can set accounts of, and
    /// [`ForkError::Layout`] if an account already exists at `address`.
    pub fn create_token_account_at(
        &mut self,
        address: Address,
        owner: &Address,
        mint: &Address,
    ) -> Result<(), ForkError> {
        let (program, _) = self.mint(mint)?;
        if self.account(&address).is_some() {
            return Err(ForkError::Layout {
                account: address.to_string(),
                reason: "already exists".into(),
            });
        }
        let account = self.new_token_account(&program, mint, owner);
        self.set_account(address, account)
    }

    /// A mint the fork can set accounts of, and the token program that owns it.
    fn mint(&self, mint: &Address) -> Result<(Address, Account), ForkError> {
        let unsupported =
            |reason: &str| ForkError::Unsupported(format!("the mint {mint} {reason}"));
        let account = self
            .account(mint)
            .ok_or_else(|| unsupported("does not exist"))?;
        if account.owner != TOKEN_PROGRAM && account.owner != TOKEN_2022_PROGRAM {
            return Err(unsupported("is not owned by SPL Token or Token-2022"));
        }
        if account.data.len() != MINT_LEN {
            return Err(unsupported("has extensions"));
        }
        if account.data.get(MINT_INITIALIZED_AT) != Some(&1) {
            return Err(unsupported("is not initialized"));
        }
        Ok((account.owner, account))
    }

    /// An empty token account of `owner` for `mint`, rent-exempt.
    fn new_token_account(&self, program: &Address, mint: &Address, owner: &Address) -> Account {
        let mut data = vec![0; ACCOUNT_LEN];
        for (range, bytes) in [
            (ACCOUNT_MINT, mint.as_ref()),
            (ACCOUNT_OWNER, owner.as_ref()),
        ] {
            if let Some(field) = data.get_mut(range) {
                field.copy_from_slice(bytes);
            }
        }
        if let Some(state) = data.get_mut(STATE_AT) {
            *state = INITIALIZED;
        }
        Account {
            lamports: self.svm.minimum_balance_for_rent_exemption(ACCOUNT_LEN),
            data,
            owner: *program,
            executable: false,
            rent_epoch: 0,
        }
    }
}

/// The address the associated token account program gives `owner`'s account for `mint`.
fn associated_token_account(owner: &Address, mint: &Address, program: &Address) -> Address {
    Address::find_program_address(
        &[owner.as_ref(), program.as_ref(), mint.as_ref()],
        &ASSOCIATED_TOKEN_PROGRAM,
    )
    .0
}

fn check_token_account(
    address: &Address,
    account: &Account,
    program: &Address,
    mint: &Address,
    owner: &Address,
) -> Result<(), ForkError> {
    let wrong = |reason: &str| ForkError::Layout {
        account: address.to_string(),
        reason: reason.to_owned(),
    };
    if account.owner != *program {
        return Err(wrong("not owned by the mint's token program"));
    }
    if account.data.len() < ACCOUNT_LEN {
        return Err(wrong("too short for a token account"));
    }
    if account.data.get(ACCOUNT_MINT) != Some(mint.as_ref()) {
        return Err(wrong("a token account of another mint"));
    }
    if account.data.get(ACCOUNT_OWNER) != Some(owner.as_ref()) {
        return Err(wrong("a token account of another owner"));
    }
    if account.data.get(STATE_AT) != Some(&INITIALIZED) {
        return Err(wrong("not an initialized, unfrozen token account"));
    }
    if account.data.get(NATIVE_TAG) != Some(&[0; 4][..]) {
        return Err(wrong("a native SOL account"));
    }
    Ok(())
}

/// The amount of the token account `account` at `address`, frozen or not.
fn token_amount(address: &Address, account: &Account) -> Result<u64, ForkError> {
    let wrong = |reason: &str| ForkError::Layout {
        account: address.to_string(),
        reason: reason.to_owned(),
    };
    if account.owner != TOKEN_PROGRAM && account.owner != TOKEN_2022_PROGRAM {
        return Err(wrong("not owned by SPL Token or Token-2022"));
    }
    if account.data.len() < ACCOUNT_LEN {
        return Err(wrong("too short for a token account"));
    }
    if account.data.get(STATE_AT).is_none_or(|state| *state == 0) {
        return Err(wrong("not an initialized token account"));
    }
    read_u64(address, &account.data, AMOUNT)
}

fn read_u64(address: &Address, data: &[u8], field: Range<usize>) -> Result<u64, ForkError> {
    data.get(field)
        .and_then(|bytes| bytes.try_into().ok())
        .map(u64::from_le_bytes)
        .ok_or_else(|| ForkError::Layout {
            account: address.to_string(),
            reason: "too short".to_owned(),
        })
}

fn write_u64(
    address: &Address,
    data: &mut [u8],
    field: Range<usize>,
    value: u64,
) -> Result<(), ForkError> {
    data.get_mut(field)
        .ok_or_else(|| ForkError::Layout {
            account: address.to_string(),
            reason: "too short".to_owned(),
        })?
        .copy_from_slice(&value.to_le_bytes());
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    const OWNER: Address = Address::from_str_const("CrhWhzxEohhjooVdd8G9ZQnyWg9Kpuo2fmqWHhtZvEq2");
    const MINT: Address = Address::from_str_const("EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v");

    fn token_account(amount: u64) -> Account {
        let mut data = vec![0; ACCOUNT_LEN];
        data[ACCOUNT_MINT].copy_from_slice(MINT.as_ref());
        data[ACCOUNT_OWNER].copy_from_slice(OWNER.as_ref());
        data[AMOUNT].copy_from_slice(&amount.to_le_bytes());
        data[STATE_AT] = INITIALIZED;
        Account {
            lamports: 2_039_280,
            data,
            owner: TOKEN_PROGRAM,
            executable: false,
            rent_epoch: 0,
        }
    }

    #[test]
    fn a_token_account_of_the_owner_for_the_mint_passes() {
        let address = Address::new_from_array([9; 32]);
        let account = token_account(7);
        check_token_account(&address, &account, &TOKEN_PROGRAM, &MINT, &OWNER).unwrap();
        assert_eq!(read_u64(&address, &account.data, AMOUNT).unwrap(), 7);
    }

    #[test]
    fn another_owners_or_mints_or_programs_account_is_refused() {
        let address = Address::new_from_array([9; 32]);
        let other = Address::new_from_array([8; 32]);
        let account = token_account(7);
        for (program, mint, owner) in [
            (TOKEN_2022_PROGRAM, MINT, OWNER),
            (TOKEN_PROGRAM, other, OWNER),
            (TOKEN_PROGRAM, MINT, other),
        ] {
            assert!(matches!(
                check_token_account(&address, &account, &program, &mint, &owner),
                Err(ForkError::Layout { .. })
            ));
        }
    }

    #[test]
    fn any_token_accounts_amount_reads_and_anything_else_is_refused() {
        let address = Address::new_from_array([9; 32]);
        let mut frozen = token_account(7);
        frozen.data[STATE_AT] = 2;
        for account in [token_account(7), frozen] {
            assert_eq!(token_amount(&address, &account).unwrap(), 7);
        }
        let mut uninitialized = token_account(7);
        uninitialized.data[STATE_AT] = 0;
        let mut short = token_account(7);
        short.data.truncate(ACCOUNT_LEN - 1);
        let mut foreign = token_account(7);
        foreign.owner = OWNER;
        for account in [uninitialized, short, foreign] {
            assert!(matches!(
                token_amount(&address, &account),
                Err(ForkError::Layout { .. })
            ));
        }
    }

    #[test]
    fn frozen_and_native_accounts_are_refused() {
        let address = Address::new_from_array([9; 32]);
        let mut frozen = token_account(7);
        frozen.data[STATE_AT] = 2;
        let mut native = token_account(7);
        native.data[NATIVE_TAG].copy_from_slice(&1_u32.to_le_bytes());
        for account in [frozen, native] {
            assert!(
                check_token_account(&address, &account, &TOKEN_PROGRAM, &MINT, &OWNER).is_err()
            );
        }
    }
}
