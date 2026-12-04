//! The accounts of each Phoenix operation, checked.
//!
//! Every operation takes the Ballast account, which is Phoenix's trader wallet, and the
//! venue's accounts: the program it calls, then the accounts of that program's instruction
//! in their order, without the trader wallet. Eternal's instructions name Eternal first, so
//! it appears once. A client builds the list from `phoenix-rise-ix`'s instruction builders
//! and drops the wallet's entry. Each account is checked against a constant of
//! [`super::address`] or the venue's configuration, and for the flags the call gives it. A
//! value of a type here is the proof.
//!
//! The Ballast account itself is checked as readable (`checked::Ballast`), whatever the
//! instruction did with it before. Its data must not be borrowed while an operation runs:
//! every call names it, and the runtime refuses a CPI on an account whose data is borrowed
//! mutably.
//!
//! Errors: a wrong program is [`PhoenixError::WrongProgram`], a wrong exchange account
//! [`PhoenixError::WrongExchangeAccount`], an account passed read-only that the call
//! changes [`BallastError::NotWritable`], and a wrong number of accounts
//! [`BallastError::WrongAccountCount`].

use core::ops::Range;

use phoenix_rise_ix::sha2_const;
use pinocchio::account_info::AccountInfo;
use pinocchio::program_error::ProgramError;
use pinocchio::pubkey::Pubkey;

use super::address::{
    ACTIVE_TRADER_BUFFER, EMBER, EMBER_STATE, EMBER_VAULT, ETERNAL, GLOBAL_CONFIG,
    GLOBAL_TRADER_INDEX, GLOBAL_VAULT, HAWKEYE, LOG_AUTHORITY, PERP_ASSET_MAP, PHOENIX_USDC_MINT,
    SPL_TOKEN, SYSTEM_PROGRAM, TRADER_PDA_INDEX, TRADER_SUBACCOUNT, USDC_MINT, WITHDRAW_QUEUE,
};
use super::config::{MAX_MARKETS, PhoenixConfig, PhoenixMarket};
use super::error::PhoenixError;
use crate::checked::{self, Ballast};
use crate::error::BallastError;
use crate::state::{BallastAccount, SEED};

/// Phoenix's discriminant of a trader account, its first eight bytes.
pub const TRADER_DISCRIMINANT: [u8; 8] = sha2_const(b"account:trader").to_le_bytes();
/// Where a trader account's header keeps its authority.
const TRADER_AUTHORITY: Range<usize> = 56..88;
/// Where it keeps its PDA index, and then its subaccount index.
const TRADER_PDA_INDEX_AT: usize = 154;
const TRADER_SUBACCOUNT_AT: usize = 155;
/// The size of a trader account's header: the account is longer.
pub const TRADER_HEADER_LEN: usize = 224;

/// The size of an SPL Token account.
const TOKEN_ACCOUNT_LEN: usize = 165;
/// Where an SPL Token account keeps its mint, its owner, its balance and its state.
const TOKEN_MINT: Range<usize> = 0..32;
const TOKEN_OWNER: Range<usize> = 32..64;
const TOKEN_AMOUNT: Range<usize> = 64..72;
const TOKEN_STATE_AT: usize = 108;
/// The state of an initialized token account that is not frozen.
const TOKEN_INITIALIZED: u8 = 1;

/// Checks that `info` is a Phoenix trader account of `authority`: owned by Eternal, with
/// the trader discriminant, `authority` in its header, and the PDA index and subaccount
/// Phoenix activates. The venue's opening checks the account with this before pinning it.
/// Every operation checks it again, for a few comparisons: no Eternal instruction changes a
/// trader account's authority today, and the check does not rely on it.
///
/// # Errors
/// [`PhoenixError::NotTheTrader`]; a borrow error if the data is borrowed mutably.
pub fn check_trader_account(info: &AccountInfo, authority: &Pubkey) -> Result<(), ProgramError> {
    if !info.is_owned_by(&ETERNAL) {
        return Err(PhoenixError::NotTheTrader.into());
    }
    let data = info.try_borrow_data()?;
    let is_traders = data.len() >= TRADER_HEADER_LEN
        && data.get(..TRADER_DISCRIMINANT.len()) == Some(TRADER_DISCRIMINANT.as_slice())
        && data.get(TRADER_AUTHORITY) == Some(authority.as_slice())
        && data.get(TRADER_PDA_INDEX_AT) == Some(&TRADER_PDA_INDEX)
        && data.get(TRADER_SUBACCOUNT_AT) == Some(&TRADER_SUBACCOUNT);
    if !is_traders {
        return Err(PhoenixError::NotTheTrader.into());
    }
    Ok(())
}

/// The balance of an SPL Token account that an operation's checks accepted.
///
/// # Errors
/// [`PhoenixError::WrongTokenAccount`] if the data is too short; a borrow error if it is
/// borrowed mutably.
pub fn token_balance(info: &AccountInfo) -> Result<u64, ProgramError> {
    let data = info.try_borrow_data()?;
    data.get(TOKEN_AMOUNT)
        .and_then(|bytes| bytes.try_into().ok())
        .map(u64::from_le_bytes)
        .ok_or_else(|| PhoenixError::WrongTokenAccount.into())
}

/// Checks that `info` is an initialized SPL Token account of `owner` for `mint`, passed
/// writable: every call that names one moves tokens in or out of it.
fn token_account<'a>(
    info: &'a AccountInfo,
    mint: &Pubkey,
    owner: &Pubkey,
) -> Result<&'a AccountInfo, ProgramError> {
    if !info.is_owned_by(&SPL_TOKEN) {
        return Err(PhoenixError::WrongTokenAccount.into());
    }
    let is_owners = {
        let data = info.try_borrow_data()?;
        data.len() == TOKEN_ACCOUNT_LEN
            && data.get(TOKEN_MINT) == Some(mint.as_slice())
            && data.get(TOKEN_OWNER) == Some(owner.as_slice())
            && data.get(TOKEN_STATE_AT) == Some(&TOKEN_INITIALIZED)
    };
    if !is_owners {
        return Err(PhoenixError::WrongTokenAccount.into());
    }
    writable(info)
}

fn program<'a>(info: &'a AccountInfo, id: &Pubkey) -> Result<&'a AccountInfo, PhoenixError> {
    if info.key() != id {
        return Err(PhoenixError::WrongProgram);
    }
    Ok(info)
}

/// An exchange account the call only reads.
fn shared<'a>(info: &'a AccountInfo, key: &Pubkey) -> Result<&'a AccountInfo, PhoenixError> {
    if info.key() != key {
        return Err(PhoenixError::WrongExchangeAccount);
    }
    Ok(info)
}

/// An exchange account the call changes.
fn shared_mut<'a>(info: &'a AccountInfo, key: &Pubkey) -> Result<&'a AccountInfo, ProgramError> {
    writable(shared(info, key)?)
}

fn writable(info: &AccountInfo) -> Result<&AccountInfo, ProgramError> {
    if !info.is_writable() {
        return Err(BallastError::NotWritable.into());
    }
    Ok(info)
}

/// The Ballast account as a wallet: the address that owns its venue accounts, and the seeds
/// it signs with.
#[derive(Clone, Copy)]
pub struct Wallet<'a> {
    info: &'a AccountInfo,
    owner: Pubkey,
    index: [u8; 2],
    bump: [u8; 1],
}

impl<'a> Wallet<'a> {
    /// The Ballast account `ballast`, checked as `checked::Ballast::readable` checks it.
    ///
    /// # Errors
    /// An error of `checked::Ballast::readable`.
    pub fn new(ballast: &'a AccountInfo) -> Result<Self, ProgramError> {
        let state = Ballast::readable(ballast)?.read()?;
        Ok(Self::of(ballast, &state))
    }

    fn of(info: &'a AccountInfo, state: &BallastAccount) -> Self {
        Self {
            info,
            owner: state.owner,
            index: *state.index.bytes(),
            bump: [state.bump],
        }
    }

    /// The Ballast account.
    #[must_use]
    pub fn info(&self) -> &'a AccountInfo {
        self.info
    }

    /// The Ballast account's owner, who pays for what the venue creates.
    #[must_use]
    pub fn owner(&self) -> &Pubkey {
        &self.owner
    }

    /// The seeds the Ballast account signs with: its address seeds and its bump.
    #[must_use]
    pub fn seeds(&self) -> [&[u8]; 4] {
        [SEED, &self.owner, &self.index, &self.bump]
    }
}

/// The Ballast account and its trader account, the one the venue's configuration pins.
#[derive(Clone, Copy)]
pub struct Trader<'a> {
    wallet: Wallet<'a>,
    account: &'a AccountInfo,
}

impl<'a> Trader<'a> {
    /// The Ballast account `ballast` and its trader account `account`, which the call only
    /// reads.
    ///
    /// # Errors
    /// - an error of `checked::Ballast::readable`, or [`BallastError::VenueNotOpen`],
    ///   [`BallastError::WrongVenue`] or [`BallastError::UnsupportedVenueConfig`] if the
    ///   trading slot does not hold a Phoenix configuration this program reads;
    /// - [`PhoenixError::WrongTraderAccount`] if `account` is not the one pinned;
    /// - an error of [`check_trader_account`].
    pub fn new(ballast: &'a AccountInfo, account: &'a AccountInfo) -> Result<Self, ProgramError> {
        Self::with_config(ballast, account, |_| Ok(())).map(|(trader, ())| trader)
    }

    /// As [`Self::new`], for a call that changes the trader account.
    ///
    /// # Errors
    /// As [`Self::new`], and [`BallastError::NotWritable`].
    pub fn writable(
        ballast: &'a AccountInfo,
        account: &'a AccountInfo,
    ) -> Result<Self, ProgramError> {
        writable(account)?;
        Self::new(ballast, account)
    }

    /// As [`Self::new`], and reads what `read` takes from the configuration in the same
    /// borrow of the Ballast account.
    fn with_config<T>(
        ballast: &'a AccountInfo,
        account: &'a AccountInfo,
        read: impl FnOnce(&PhoenixConfig) -> Result<T, ProgramError>,
    ) -> Result<(Self, T), ProgramError> {
        let (wallet, read) = {
            let state = Ballast::readable(ballast)?.read()?;
            let config = state.venue::<PhoenixConfig>()?;
            if account.key() != &config.trader_account {
                return Err(PhoenixError::WrongTraderAccount.into());
            }
            (Wallet::of(ballast, &state), read(config)?)
        };
        check_trader_account(account, ballast.key())?;
        Ok((Self { wallet, account }, read))
    }

    /// The Ballast account, as Phoenix's trader wallet.
    #[must_use]
    pub fn wallet(&self) -> &Wallet<'a> {
        &self.wallet
    }

    /// The trader account.
    #[must_use]
    pub fn account(&self) -> &'a AccountInfo {
        self.account
    }
}

/// The accounts of `RegisterTrader`, which creates the Ballast account's trader account.
///
/// Accounts, in order:
/// 0. Eternal;
/// 1. Eternal's log authority;
/// 2. the global configuration;
/// 3. `[writable, signer]` the Ballast account's owner, who pays the rent;
/// 4. `[writable]` the trader account to create. Eternal derives its address from the
///    Ballast account and refuses any other;
/// 5. the System program.
pub struct Register<'a> {
    pub(super) eternal: &'a AccountInfo,
    pub(super) log_authority: &'a AccountInfo,
    pub(super) global_config: &'a AccountInfo,
    pub(super) payer: &'a AccountInfo,
    pub(super) wallet: Wallet<'a>,
    pub(super) trader_account: &'a AccountInfo,
    pub(super) system_program: &'a AccountInfo,
}

impl<'a> Register<'a> {
    /// Checks the accounts of a registration of `ballast`'s trader account.
    ///
    /// # Errors
    /// See the module; an error of [`Wallet::new`], and [`BallastError::MissingSignature`] or
    /// [`BallastError::NotTheOwner`] if the payer is not the Ballast account's owner signing.
    pub fn new(
        ballast: &'a AccountInfo,
        accounts: &'a [AccountInfo],
    ) -> Result<Self, ProgramError> {
        let [
            eternal,
            log_authority,
            global_config,
            payer,
            trader_account,
            system_program,
        ] = checked::exactly(accounts)?;
        let wallet = Wallet::new(ballast)?;
        checked::Signer::new(writable(payer)?)?;
        if payer.key() != wallet.owner() {
            return Err(BallastError::NotTheOwner.into());
        }
        Ok(Self {
            eternal: program(eternal, &ETERNAL)?,
            log_authority: shared(log_authority, &LOG_AUTHORITY)?,
            global_config: shared(global_config, &GLOBAL_CONFIG)?,
            payer,
            wallet,
            trader_account: writable(trader_account)?,
            system_program: program(system_program, &SYSTEM_PROGRAM)?,
        })
    }
}

/// The accounts of Ember's `Deposit` and `Withdraw`, which wrap the Ballast account's USDC
/// into Phoenix's collateral token and back.
///
/// Accounts, in order:
/// 0. Ember;
/// 1. Ember's state;
/// 2. the USDC mint;
/// 3. `[writable]` the mint of Phoenix's collateral token;
/// 4. `[writable]` the Ballast account's USDC token account;
/// 5. `[writable]` the Ballast account's token account of Phoenix's collateral token;
/// 6. `[writable]` Ember's vault;
/// 7. the SPL Token program.
pub struct Ember<'a> {
    pub(super) program: &'a AccountInfo,
    pub(super) wallet: Wallet<'a>,
    pub(super) state: &'a AccountInfo,
    pub(super) usdc_mint: &'a AccountInfo,
    pub(super) phoenix_usdc_mint: &'a AccountInfo,
    pub(super) usdc_account: &'a AccountInfo,
    pub(super) phoenix_usdc_account: &'a AccountInfo,
    pub(super) vault: &'a AccountInfo,
    pub(super) token_program: &'a AccountInfo,
}

impl<'a> Ember<'a> {
    /// Checks the accounts of a wrap or unwrap for `ballast`.
    ///
    /// # Errors
    /// See the module; an error of [`Wallet::new`], and [`PhoenixError::WrongTokenAccount`]
    /// if a token account is not the Ballast account's for its mint.
    pub fn new(
        ballast: &'a AccountInfo,
        accounts: &'a [AccountInfo],
    ) -> Result<Self, ProgramError> {
        let [
            ember,
            ember_state,
            usdc_mint,
            phoenix_usdc_mint,
            usdc_account,
            phoenix_usdc_account,
            ember_vault,
            token_program,
        ] = checked::exactly(accounts)?;
        let wallet = Wallet::new(ballast)?;
        Ok(Self {
            program: program(ember, &EMBER)?,
            state: shared(ember_state, &EMBER_STATE)?,
            usdc_mint: shared(usdc_mint, &USDC_MINT)?,
            phoenix_usdc_mint: shared_mut(phoenix_usdc_mint, &PHOENIX_USDC_MINT)?,
            usdc_account: token_account(usdc_account, &USDC_MINT, ballast.key())?,
            phoenix_usdc_account: token_account(
                phoenix_usdc_account,
                &PHOENIX_USDC_MINT,
                ballast.key(),
            )?,
            vault: shared_mut(ember_vault, &EMBER_VAULT)?,
            token_program: program(token_program, &SPL_TOKEN)?,
            wallet,
        })
    }
}

/// The accounts of `DepositFunds`, which moves Phoenix's collateral token from the Ballast
/// account into its trader account.
///
/// Accounts, in order:
/// 0. Eternal;
/// 1. Eternal's log authority;
/// 2. `[writable]` the global configuration;
/// 3. `[writable]` the Ballast account's token account of Phoenix's collateral token;
/// 4. `[writable]` the trader account;
/// 5. `[writable]` the global vault;
/// 6. the SPL Token program;
/// 7. `[writable]` the global trader index;
/// 8. `[writable]` the active trader buffer.
pub struct Deposit<'a> {
    pub(super) eternal: &'a AccountInfo,
    pub(super) log_authority: &'a AccountInfo,
    pub(super) global_config: &'a AccountInfo,
    pub(super) phoenix_usdc_account: &'a AccountInfo,
    pub(super) trader: Trader<'a>,
    pub(super) global_vault: &'a AccountInfo,
    pub(super) token_program: &'a AccountInfo,
    pub(super) global_trader_index: &'a AccountInfo,
    pub(super) active_trader_buffer: &'a AccountInfo,
}

impl<'a> Deposit<'a> {
    /// Checks the accounts of a deposit for `ballast`.
    ///
    /// # Errors
    /// See the module; an error of [`Trader::writable`], and
    /// [`PhoenixError::WrongTokenAccount`].
    pub fn new(
        ballast: &'a AccountInfo,
        accounts: &'a [AccountInfo],
    ) -> Result<Self, ProgramError> {
        let [
            eternal,
            log_authority,
            global_config,
            phoenix_usdc_account,
            trader_account,
            global_vault,
            token_program,
            global_trader_index,
            active_trader_buffer,
        ] = checked::exactly(accounts)?;
        Ok(Self {
            eternal: program(eternal, &ETERNAL)?,
            log_authority: shared(log_authority, &LOG_AUTHORITY)?,
            global_config: shared_mut(global_config, &GLOBAL_CONFIG)?,
            phoenix_usdc_account: token_account(
                phoenix_usdc_account,
                &PHOENIX_USDC_MINT,
                ballast.key(),
            )?,
            trader: Trader::writable(ballast, trader_account)?,
            global_vault: shared_mut(global_vault, &GLOBAL_VAULT)?,
            token_program: program(token_program, &SPL_TOKEN)?,
            global_trader_index: shared_mut(global_trader_index, &GLOBAL_TRADER_INDEX)?,
            active_trader_buffer: shared_mut(active_trader_buffer, &ACTIVE_TRADER_BUFFER)?,
        })
    }
}

/// The accounts of `WithdrawFunds`, which moves Phoenix's collateral token from the trader
/// account to the Ballast account, at once or through the withdraw queue.
///
/// Accounts, in order:
/// 0. Eternal;
/// 1. Eternal's log authority;
/// 2. `[writable]` the global configuration;
/// 3. `[writable]` the trader account;
/// 4. `[writable]` the perp asset map;
/// 5. `[writable]` the global vault;
/// 6. `[writable]` the Ballast account's token account of Phoenix's collateral token;
/// 7. the SPL Token program;
/// 8. `[writable]` the global trader index;
/// 9. `[writable]` the active trader buffer;
/// 10. `[writable]` the withdraw queue.
pub struct Withdraw<'a> {
    pub(super) eternal: &'a AccountInfo,
    pub(super) log_authority: &'a AccountInfo,
    pub(super) global_config: &'a AccountInfo,
    pub(super) trader: Trader<'a>,
    pub(super) perp_asset_map: &'a AccountInfo,
    pub(super) global_vault: &'a AccountInfo,
    pub(super) phoenix_usdc_account: &'a AccountInfo,
    pub(super) token_program: &'a AccountInfo,
    pub(super) global_trader_index: &'a AccountInfo,
    pub(super) active_trader_buffer: &'a AccountInfo,
    pub(super) queue: &'a AccountInfo,
}

impl<'a> Withdraw<'a> {
    /// Checks the accounts of a withdrawal for `ballast`.
    ///
    /// # Errors
    /// See the module; an error of [`Trader::writable`], and
    /// [`PhoenixError::WrongTokenAccount`].
    pub fn new(
        ballast: &'a AccountInfo,
        accounts: &'a [AccountInfo],
    ) -> Result<Self, ProgramError> {
        let [
            eternal,
            log_authority,
            global_config,
            trader_account,
            perp_asset_map,
            global_vault,
            phoenix_usdc_account,
            token_program,
            global_trader_index,
            active_trader_buffer,
            withdraw_queue,
        ] = checked::exactly(accounts)?;
        Ok(Self {
            eternal: program(eternal, &ETERNAL)?,
            log_authority: shared(log_authority, &LOG_AUTHORITY)?,
            global_config: shared_mut(global_config, &GLOBAL_CONFIG)?,
            trader: Trader::writable(ballast, trader_account)?,
            perp_asset_map: shared_mut(perp_asset_map, &PERP_ASSET_MAP)?,
            global_vault: shared_mut(global_vault, &GLOBAL_VAULT)?,
            phoenix_usdc_account: token_account(
                phoenix_usdc_account,
                &PHOENIX_USDC_MINT,
                ballast.key(),
            )?,
            token_program: program(token_program, &SPL_TOKEN)?,
            global_trader_index: shared_mut(global_trader_index, &GLOBAL_TRADER_INDEX)?,
            active_trader_buffer: shared_mut(active_trader_buffer, &ACTIVE_TRADER_BUFFER)?,
            queue: shared_mut(withdraw_queue, &WITHDRAW_QUEUE)?,
        })
    }
}

/// The accounts of `ConsumeWithdrawQueue`, the permissionless crank that pays queued
/// withdrawals, for the Ballast account's request.
///
/// Accounts, in order:
/// 0. Eternal;
/// 1. Eternal's log authority;
/// 2. `[writable]` the global configuration;
/// 3. `[writable]` the perp asset map;
/// 4. `[writable]` the global vault;
/// 5. `[writable]` the global trader index;
/// 6. `[writable]` the active trader buffer;
/// 7. `[writable]` the withdraw queue;
/// 8. the SPL Token program;
/// 9. `[writable]` the Ballast account's token account of Phoenix's collateral token;
/// 10. `[writable]` the trader account.
pub struct Crank<'a> {
    pub(super) eternal: &'a AccountInfo,
    pub(super) log_authority: &'a AccountInfo,
    pub(super) global_config: &'a AccountInfo,
    pub(super) perp_asset_map: &'a AccountInfo,
    pub(super) global_vault: &'a AccountInfo,
    pub(super) global_trader_index: &'a AccountInfo,
    pub(super) active_trader_buffer: &'a AccountInfo,
    pub(super) withdraw_queue: &'a AccountInfo,
    pub(super) token_program: &'a AccountInfo,
    pub(super) phoenix_usdc_account: &'a AccountInfo,
    pub(super) trader: Trader<'a>,
}

impl<'a> Crank<'a> {
    /// Checks the accounts of a crank of `ballast`'s queued withdrawal.
    ///
    /// # Errors
    /// See the module; an error of [`Trader::writable`], and
    /// [`PhoenixError::WrongTokenAccount`].
    pub fn new(
        ballast: &'a AccountInfo,
        accounts: &'a [AccountInfo],
    ) -> Result<Self, ProgramError> {
        let [
            eternal,
            log_authority,
            global_config,
            perp_asset_map,
            global_vault,
            global_trader_index,
            active_trader_buffer,
            withdraw_queue,
            token_program,
            phoenix_usdc_account,
            trader_account,
        ] = checked::exactly(accounts)?;
        Ok(Self {
            eternal: program(eternal, &ETERNAL)?,
            log_authority: shared(log_authority, &LOG_AUTHORITY)?,
            global_config: shared_mut(global_config, &GLOBAL_CONFIG)?,
            perp_asset_map: shared_mut(perp_asset_map, &PERP_ASSET_MAP)?,
            global_vault: shared_mut(global_vault, &GLOBAL_VAULT)?,
            global_trader_index: shared_mut(global_trader_index, &GLOBAL_TRADER_INDEX)?,
            active_trader_buffer: shared_mut(active_trader_buffer, &ACTIVE_TRADER_BUFFER)?,
            withdraw_queue: shared_mut(withdraw_queue, &WITHDRAW_QUEUE)?,
            token_program: program(token_program, &SPL_TOKEN)?,
            phoenix_usdc_account: token_account(
                phoenix_usdc_account,
                &PHOENIX_USDC_MINT,
                ballast.key(),
            )?,
            trader: Trader::writable(ballast, trader_account)?,
        })
    }
}

/// The accounts of an order or a cancellation on one market: `PlaceMarketOrder` and
/// `CancelAll`.
///
/// Accounts, in order:
/// 0. Eternal;
/// 1. Eternal's log authority;
/// 2. `[writable]` the global configuration;
/// 3. `[writable]` the trader account;
/// 4. `[writable]` the perp asset map;
/// 5. `[writable]` the global trader index;
/// 6. `[writable]` the active trader buffer;
/// 7. `[writable]` the market's order book;
/// 8. `[writable]` the market's splines.
pub struct Market<'a> {
    pub(super) eternal: &'a AccountInfo,
    pub(super) log_authority: &'a AccountInfo,
    pub(super) global_config: &'a AccountInfo,
    pub(super) trader: Trader<'a>,
    pub(super) perp_asset_map: &'a AccountInfo,
    pub(super) global_trader_index: &'a AccountInfo,
    pub(super) active_trader_buffer: &'a AccountInfo,
    pub(super) orderbook: &'a AccountInfo,
    pub(super) splines: &'a AccountInfo,
    pinned: PhoenixMarket,
}

impl<'a> Market<'a> {
    /// Checks the accounts of a call on one of `ballast`'s pinned markets.
    ///
    /// # Errors
    /// See the module; an error of [`Trader::writable`], and [`PhoenixError::UnknownMarket`]
    /// if the order book and splines are not a market the configuration pins.
    pub fn new(
        ballast: &'a AccountInfo,
        accounts: &'a [AccountInfo],
    ) -> Result<Self, ProgramError> {
        let [
            eternal,
            log_authority,
            global_config,
            trader_account,
            perp_asset_map,
            global_trader_index,
            active_trader_buffer,
            orderbook,
            splines,
        ] = checked::exactly(accounts)?;
        writable(trader_account)?;
        let (trader, pinned) = Trader::with_config(ballast, trader_account, |config| {
            Ok(*config.market(orderbook.key(), splines.key())?)
        })?;
        Ok(Self {
            eternal: program(eternal, &ETERNAL)?,
            log_authority: shared(log_authority, &LOG_AUTHORITY)?,
            global_config: shared_mut(global_config, &GLOBAL_CONFIG)?,
            trader,
            perp_asset_map: shared_mut(perp_asset_map, &PERP_ASSET_MAP)?,
            global_trader_index: shared_mut(global_trader_index, &GLOBAL_TRADER_INDEX)?,
            active_trader_buffer: shared_mut(active_trader_buffer, &ACTIVE_TRADER_BUFFER)?,
            orderbook: writable(orderbook)?,
            splines: writable(splines)?,
            pinned,
        })
    }

    /// The pinned market the accounts name.
    #[must_use]
    pub fn market(&self) -> &PhoenixMarket {
        &self.pinned
    }
}

/// The accounts of Hawkeye's views of the trader account: `ViewMargin` and
/// `ViewMarginForAsset`. All are read-only.
///
/// Accounts, in order:
/// 0. Hawkeye;
/// 1. Eternal;
/// 2. the global configuration;
/// 3. the global trader index;
/// 4. the active trader buffer;
/// 5. the perp asset map;
/// 6. the trader account.
pub struct Views<'a> {
    pub(super) hawkeye: &'a AccountInfo,
    pub(super) eternal: &'a AccountInfo,
    pub(super) global_config: &'a AccountInfo,
    pub(super) global_trader_index: &'a AccountInfo,
    pub(super) active_trader_buffer: &'a AccountInfo,
    pub(super) perp_asset_map: &'a AccountInfo,
    pub(super) trader: Trader<'a>,
    assets: [Option<u32>; MAX_MARKETS],
}

impl<'a> Views<'a> {
    /// Checks the accounts of a view of `ballast`'s trader account.
    ///
    /// # Errors
    /// See the module, and an error of [`Trader::new`].
    pub fn new(
        ballast: &'a AccountInfo,
        accounts: &'a [AccountInfo],
    ) -> Result<Self, ProgramError> {
        let [
            hawkeye,
            eternal,
            global_config,
            global_trader_index,
            active_trader_buffer,
            perp_asset_map,
            trader_account,
        ] = checked::exactly(accounts)?;
        let (trader, assets) = Trader::with_config(ballast, trader_account, |config| {
            let mut assets = [None; MAX_MARKETS];
            for (asset, market) in assets.iter_mut().zip(config.markets()) {
                *asset = Some(market.asset_id());
            }
            Ok(assets)
        })?;
        Ok(Self {
            hawkeye: program(hawkeye, &HAWKEYE)?,
            eternal: program(eternal, &ETERNAL)?,
            global_config: shared(global_config, &GLOBAL_CONFIG)?,
            global_trader_index: shared(global_trader_index, &GLOBAL_TRADER_INDEX)?,
            active_trader_buffer: shared(active_trader_buffer, &ACTIVE_TRADER_BUFFER)?,
            perp_asset_map: shared(perp_asset_map, &PERP_ASSET_MAP)?,
            trader,
            assets,
        })
    }

    /// The assets of the pinned markets, in the configuration's order.
    pub fn assets(&self) -> impl Iterator<Item = u32> + '_ {
        self.assets.iter().flatten().copied()
    }
}
