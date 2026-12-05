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
use pinocchio::account_info::{AccountInfo, Ref};
use pinocchio::instruction::Seed;
use pinocchio::program_error::ProgramError;
use pinocchio::pubkey::Pubkey;

use super::address::{
    ACTIVE_TRADER_BUFFER, EMBER, EMBER_STATE, EMBER_VAULT, ETERNAL, GLOBAL_CONFIG,
    GLOBAL_TRADER_INDEX, GLOBAL_VAULT, HAWKEYE, LOG_AUTHORITY, PERP_ASSET_MAP, PHOENIX_USDC_MINT,
    SPL_TOKEN, SPLINE_SEED, SYSTEM_PROGRAM, TRADER_PDA_INDEX, TRADER_SUBACCOUNT, USDC_MINT,
    WITHDRAW_QUEUE,
};
use super::config::{MAX_MARKETS, PhoenixConfig, PhoenixMarket};
use super::error::PhoenixError;
use super::queue::{Queue, Queued};
use crate::checked::{self, Ballast};
use crate::env::Env;
use crate::error::BallastError;
use crate::instruction::{AccountSpec, concat};
use crate::state::{BallastAccount, PdaSeeds};

/// Phoenix's discriminant of a trader account, its first eight bytes.
pub const TRADER_DISCRIMINANT: [u8; 8] = sha2_const(b"account:trader").to_le_bytes();
/// Where a trader account's header keeps its authority.
const TRADER_AUTHORITY: Range<usize> = 56..88;
/// Where it keeps its PDA index, and then its subaccount index.
const TRADER_PDA_INDEX_AT: usize = 154;
const TRADER_SUBACCOUNT_AT: usize = 155;
/// Where it keeps the number of positions it has room for, a `u32`.
pub const TRADER_MAX_POSITIONS: Range<usize> = 112..116;
/// The size of a trader account's header: the account is longer.
pub const TRADER_HEADER_LEN: usize = 224;

/// Phoenix's discriminant of a market's order book, its first eight bytes.
pub const ORDERBOOK_DISCRIMINANT: [u8; 8] = sha2_const(b"account:orderbook").to_le_bytes();
/// Where an order book's header keeps the id of the market's asset, a `u32`: after the
/// discriminant, the market's status and lot decimals, padding and a sequence number.
pub const ORDERBOOK_ASSET_ID: Range<usize> = 32..36;

/// The size of an SPL Token account.
const TOKEN_ACCOUNT_LEN: usize = 165;
/// Where an SPL Token account keeps its mint, its owner and its state.
const TOKEN_MINT: Range<usize> = 0..32;
const TOKEN_OWNER: Range<usize> = 32..64;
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

/// How the groups list the accounts they share. An instruction that takes several groups lists
/// a shared account once, at its first place (`instruction::merge`), so each is described the
/// same way in every group, and only its writability differs.
mod spec {
    use super::{
        ACTIVE_TRADER_BUFFER, AccountSpec, ETERNAL, GLOBAL_CONFIG, GLOBAL_TRADER_INDEX,
        LOG_AUTHORITY, PERP_ASSET_MAP, SPL_TOKEN, USDC_MINT,
    };

    pub(super) const ETERNAL_PROGRAM: AccountSpec =
        AccountSpec::new("eternal", "Phoenix's exchange program, Eternal").at(ETERNAL);
    pub(super) const LOG_AUTHORITY_ACCOUNT: AccountSpec =
        AccountSpec::new("log_authority", "Eternal's log authority").at(LOG_AUTHORITY);
    pub(super) const GLOBAL_CONFIG_ACCOUNT: AccountSpec =
        AccountSpec::new("global_config", "Phoenix's global configuration").at(GLOBAL_CONFIG);
    pub(super) const PERP_ASSET_MAP_ACCOUNT: AccountSpec =
        AccountSpec::new("perp_asset_map", "Phoenix's map of its perp assets").at(PERP_ASSET_MAP);
    pub(super) const GLOBAL_TRADER_INDEX_ACCOUNT: AccountSpec =
        AccountSpec::new("global_trader_index", "Phoenix's index of trader accounts")
            .at(GLOBAL_TRADER_INDEX);
    pub(super) const ACTIVE_TRADER_BUFFER_ACCOUNT: AccountSpec =
        AccountSpec::new("active_trader_buffer", "Phoenix's buffer of active traders")
            .at(ACTIVE_TRADER_BUFFER);
    pub(super) const TOKEN_PROGRAM: AccountSpec =
        AccountSpec::new("token_program", "SPL Token").at(SPL_TOKEN);
    pub(super) const USDC_MINT_ACCOUNT: AccountSpec =
        AccountSpec::new("usdc_mint", "the USDC mint").at(USDC_MINT);
    pub(super) const PHOENIX_USDC_ACCOUNT: AccountSpec = AccountSpec::new(
        "phoenix_usdc_account",
        "the account's token account of Phoenix's wrapped USDC",
    )
    .writable();
    pub(super) const TRADER_ACCOUNT: AccountSpec = AccountSpec::new(
        "trader_account",
        "the account's Phoenix trader account, the one the venue pinned",
    );
}

/// The USDC mint, as Ember's group lists it.
pub const USDC_MINT_ACCOUNT: AccountSpec = spec::USDC_MINT_ACCOUNT;

/// Phoenix's withdraw queue, read-only: an autopilot instruction reads the trader's requests
/// in it ([`super::queue`]). A withdrawal and the crank change it, and take it writable.
pub const WITHDRAW_QUEUE_ACCOUNT: AccountSpec =
    AccountSpec::new("withdraw_queue", "Phoenix's queue of withdrawals").at(WITHDRAW_QUEUE);

/// Checks that `info` is Phoenix's withdraw queue, for reading.
///
/// # Errors
/// [`PhoenixError::WrongExchangeAccount`] if it is another account.
pub fn withdraw_queue(info: &AccountInfo) -> Result<&AccountInfo, PhoenixError> {
    shared(info, &WITHDRAW_QUEUE)
}

/// The vault of the collateral that Phoenix holds for all traders.
const GLOBAL_VAULT_ACCOUNT: AccountSpec =
    AccountSpec::new("global_vault", "Phoenix's vault of its traders' collateral")
        .writable()
        .at(GLOBAL_VAULT);

/// The Ballast account as a wallet: the address that owns its venue accounts, and the seeds
/// it signs with.
#[derive(Clone, Copy)]
pub struct Wallet<'a> {
    info: &'a AccountInfo,
    seeds: PdaSeeds,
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
            seeds: PdaSeeds::of(state),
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
        self.seeds.owner()
    }

    /// The seeds the Ballast account signs with: its address seeds and its bump.
    #[must_use]
    pub fn seeds(&self) -> [Seed<'_>; 4] {
        self.seeds.seeds()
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
    /// The accounts, in order, as an instruction lists them.
    pub const ACCOUNTS: [AccountSpec; 8] = [
        AccountSpec::new("ember", "Phoenix's program that wraps USDC, Ember").at(EMBER),
        AccountSpec::new("ember_state", "Ember's state").at(EMBER_STATE),
        spec::USDC_MINT_ACCOUNT,
        AccountSpec::new("phoenix_usdc_mint", "the mint of Phoenix's wrapped USDC")
            .writable()
            .at(PHOENIX_USDC_MINT),
        AccountSpec::new("usdc_account", "the account's USDC token account").writable(),
        spec::PHOENIX_USDC_ACCOUNT,
        AccountSpec::new("ember_vault", "Ember's vault of the USDC it wraps")
            .writable()
            .at(EMBER_VAULT),
        spec::TOKEN_PROGRAM,
    ];

    /// The number of accounts.
    pub const LEN: usize = Self::ACCOUNTS.len();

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
    /// The accounts, in order, as an instruction lists them.
    pub const ACCOUNTS: [AccountSpec; 9] = [
        spec::ETERNAL_PROGRAM,
        spec::LOG_AUTHORITY_ACCOUNT,
        spec::GLOBAL_CONFIG_ACCOUNT.writable(),
        spec::PHOENIX_USDC_ACCOUNT,
        spec::TRADER_ACCOUNT.writable(),
        GLOBAL_VAULT_ACCOUNT,
        spec::TOKEN_PROGRAM,
        spec::GLOBAL_TRADER_INDEX_ACCOUNT.writable(),
        spec::ACTIVE_TRADER_BUFFER_ACCOUNT.writable(),
    ];

    /// The number of accounts.
    pub const LEN: usize = Self::ACCOUNTS.len();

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
    /// The accounts, in order, as an instruction lists them.
    pub const ACCOUNTS: [AccountSpec; 11] = [
        spec::ETERNAL_PROGRAM,
        spec::LOG_AUTHORITY_ACCOUNT,
        spec::GLOBAL_CONFIG_ACCOUNT.writable(),
        spec::TRADER_ACCOUNT.writable(),
        spec::PERP_ASSET_MAP_ACCOUNT.writable(),
        GLOBAL_VAULT_ACCOUNT,
        spec::PHOENIX_USDC_ACCOUNT,
        spec::TOKEN_PROGRAM,
        spec::GLOBAL_TRADER_INDEX_ACCOUNT.writable(),
        spec::ACTIVE_TRADER_BUFFER_ACCOUNT.writable(),
        WITHDRAW_QUEUE_ACCOUNT.writable(),
    ];

    /// The number of accounts.
    pub const LEN: usize = Self::ACCOUNTS.len();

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

    /// The trader's active requests in the withdraw queue, whoever made them.
    ///
    /// # Errors
    /// An error of [`Queue::new`] or [`Queue::queued`]; a borrow error if the queue's data is
    /// borrowed mutably.
    pub fn queued(&self) -> Result<Queued, ProgramError> {
        let data = self.queue.try_borrow_data()?;
        Ok(Queue::new(&data)?.queued(self.trader.account().key())?)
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

/// The accounts an order or a cancellation takes before its market's order book and splines.
const BEFORE_THE_MARKET: [AccountSpec; 7] = [
    spec::ETERNAL_PROGRAM,
    spec::LOG_AUTHORITY_ACCOUNT,
    spec::GLOBAL_CONFIG_ACCOUNT.writable(),
    spec::TRADER_ACCOUNT.writable(),
    spec::PERP_ASSET_MAP_ACCOUNT.writable(),
    spec::GLOBAL_TRADER_INDEX_ACCOUNT.writable(),
    spec::ACTIVE_TRADER_BUFFER_ACCOUNT.writable(),
];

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
    /// The accounts, in order, as an instruction lists them.
    pub const ACCOUNTS: [AccountSpec; 9] = concat(&[
        &BEFORE_THE_MARKET,
        &[
            AccountSpec::new("orderbook", "the order book of a market the venue pinned").writable(),
            AccountSpec::new("splines", "that market's splines").writable(),
        ],
    ]);

    /// The number of accounts.
    pub const LEN: usize = Self::ACCOUNTS.len();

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

/// The accounts of an order on every pinned market at once: an autopilot's reduction, which
/// closes a share of every position (ADR 0009). [`Market`]'s accounts, with the order book and
/// splines of each pinned market in the configuration's order, so that a caller has no market
/// to choose: reducing one market at a time would let it close the same hedge again and again.
/// A place without a pinned market takes this program's address for both, as [`Open`] does.
/// That address is checked alone, writable or not: the runtime passes a program the
/// transaction calls read-only, whatever the transaction asks.
///
/// Accounts, in order:
/// 0. Eternal;
/// 1. Eternal's log authority;
/// 2. `[writable]` the global configuration;
/// 3. `[writable]` the trader account;
/// 4. `[writable]` the perp asset map;
/// 5. `[writable]` the global trader index;
/// 6. `[writable]` the active trader buffer;
/// 7. and 8. `[writable]` the first pinned market's order book and splines;
/// 9. and 10. `[writable]` the second's; if there is none, this program's address for both,
///    read-only;
/// 11. and 12. `[writable]` the third's, likewise.
pub struct Markets<'a> {
    markets: [Option<Market<'a>>; MAX_MARKETS],
    perp_asset_map: &'a AccountInfo,
}

impl<'a> Markets<'a> {
    /// The accounts, in order, as an instruction lists them.
    pub const ACCOUNTS: [AccountSpec; BEFORE_THE_MARKET.len() + 2 * MAX_MARKETS] = concat(&[
        &BEFORE_THE_MARKET,
        &[
            orderbook(
                "orderbook_0",
                "the order book of the first market the venue pinned",
            )
            .writable(),
            splines("splines_0", "the first market's splines").writable(),
            orderbook(
                "orderbook_1",
                "the order book of the second market the venue pinned; if none, this program's \
                 address, read-only",
            )
            .writable(),
            splines(
                "splines_1",
                "the second market's splines; if none, this program's address, read-only",
            )
            .writable(),
            orderbook(
                "orderbook_2",
                "the order book of the third market the venue pinned; if none, this program's \
                 address, read-only",
            )
            .writable(),
            splines(
                "splines_2",
                "the third market's splines; if none, this program's address, read-only",
            )
            .writable(),
        ],
    ]);

    /// The number of accounts.
    pub const LEN: usize = Self::ACCOUNTS.len();

    /// Checks the accounts of an order on every market `ballast`'s configuration pins.
    ///
    /// # Errors
    /// See the module; an error of [`Trader::writable`]; and [`PhoenixError::UnknownMarket`]
    /// if an order book and splines are not the market pinned at their place, or not this
    /// program's address where none is.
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
            orderbook_0,
            splines_0,
            orderbook_1,
            splines_1,
            orderbook_2,
            splines_2,
        ] = checked::exactly(accounts)?;
        writable(trader_account)?;
        let (trader, pinned) = Trader::with_config(ballast, trader_account, |config| {
            let mut pinned = [None; MAX_MARKETS];
            for (place, market) in pinned.iter_mut().zip(config.markets()) {
                *place = Some(*market);
            }
            Ok(pinned)
        })?;
        let eternal = program(eternal, &ETERNAL)?;
        let log_authority = shared(log_authority, &LOG_AUTHORITY)?;
        let global_config = shared_mut(global_config, &GLOBAL_CONFIG)?;
        let perp_asset_map = shared_mut(perp_asset_map, &PERP_ASSET_MAP)?;
        let global_trader_index = shared_mut(global_trader_index, &GLOBAL_TRADER_INDEX)?;
        let active_trader_buffer = shared_mut(active_trader_buffer, &ACTIVE_TRADER_BUFFER)?;
        let given = [
            (orderbook_0, splines_0),
            (orderbook_1, splines_1),
            (orderbook_2, splines_2),
        ];
        let mut markets = [const { None }; MAX_MARKETS];
        for ((market, (orderbook, splines)), pinned) in markets.iter_mut().zip(given).zip(pinned) {
            let Some(pinned) = pinned else {
                if orderbook.key() != &crate::ID || splines.key() != &crate::ID {
                    return Err(PhoenixError::UnknownMarket.into());
                }
                continue;
            };
            if orderbook.key() != &pinned.orderbook || splines.key() != &pinned.splines {
                return Err(PhoenixError::UnknownMarket.into());
            }
            *market = Some(Market {
                eternal,
                log_authority,
                global_config,
                trader,
                perp_asset_map,
                global_trader_index,
                active_trader_buffer,
                orderbook: writable(orderbook)?,
                splines: writable(splines)?,
                pinned,
            });
        }
        Ok(Self {
            markets,
            perp_asset_map,
        })
    }

    /// The pinned markets, at their places in the configuration; `None` where none is.
    pub fn markets(&self) -> impl Iterator<Item = Option<&Market<'a>>> {
        self.markets.iter().map(Option::as_ref)
    }

    /// The data of Phoenix's perp asset map, borrowed to read the markets' oracle prices
    /// ([`super::asset_map`]). The account is the one at Phoenix's address, checked by
    /// [`Self::new`], and Eternal's: only Eternal writes it.
    ///
    /// # Errors
    /// [`PhoenixError::WrongExchangeAccount`] if Eternal does not own the account; a borrow
    /// error if its data is borrowed mutably.
    pub fn asset_map(&self) -> Result<Ref<'a, [u8]>, ProgramError> {
        if !self.perp_asset_map.is_owned_by(&ETERNAL) {
            return Err(PhoenixError::WrongExchangeAccount.into());
        }
        self.perp_asset_map.try_borrow_data()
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
    /// The accounts, in order, as an instruction lists them.
    pub const ACCOUNTS: [AccountSpec; 7] = [
        AccountSpec::new("hawkeye", "Phoenix's program that reports margin, Hawkeye").at(HAWKEYE),
        spec::ETERNAL_PROGRAM,
        spec::GLOBAL_CONFIG_ACCOUNT,
        spec::GLOBAL_TRADER_INDEX_ACCOUNT,
        spec::ACTIVE_TRADER_BUFFER_ACCOUNT,
        spec::PERP_ASSET_MAP_ACCOUNT,
        spec::TRADER_ACCOUNT,
    ];

    /// The number of accounts.
    pub const LEN: usize = Self::ACCOUNTS.len();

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

/// The accounts of `open_phoenix`, which pins the Ballast account's trader account and the
/// markets it may trade. The opening only reads them.
///
/// Accounts, in order:
/// 0. the trader account Phoenix registered for the Ballast account;
/// 1. and 2. the first market's order book and splines;
/// 3. and 4. the second market's, or this program's address for both if there is none;
/// 5. and 6. the third market's, likewise. A market follows only a market.
pub struct Open;

impl Open {
    /// The accounts, in order, as an instruction lists them.
    pub const ACCOUNTS: [AccountSpec; 1 + 2 * MAX_MARKETS] = [
        AccountSpec::new(
            "trader_account",
            "the account's Phoenix trader account, which Phoenix registered for it",
        ),
        orderbook("orderbook_0", "the order book of the first market to pin"),
        splines("splines_0", "the first market's splines"),
        orderbook(
            "orderbook_1",
            "the order book of the second market to pin; this program's address if none",
        ),
        splines(
            "splines_1",
            "the second market's splines; this program's address if none",
        ),
        orderbook(
            "orderbook_2",
            "the order book of the third market to pin; this program's address if none",
        ),
        splines(
            "splines_2",
            "the third market's splines; this program's address if none",
        ),
    ];

    /// The number of accounts.
    pub const LEN: usize = Self::ACCOUNTS.len();

    /// The configuration that pins the accounts, checked for the Ballast account `ballast`:
    /// the trader account and the markets given, in order. Each market's asset is read from
    /// its order book.
    ///
    /// # Errors
    /// - [`BallastError::WrongAccountCount`] unless there are [`Self::LEN`] accounts;
    /// - an error of [`check_trader_account`], and [`PhoenixError::TooFewPositions`] if the
    ///   trader account has room for fewer positions than the markets;
    /// - [`PhoenixError::NotAMarket`] for an order book that is not Phoenix's, or splines
    ///   that are not Phoenix's address of them;
    /// - [`PhoenixError::InvalidMarkets`] for no market, a market after an unused one, or a
    ///   configuration [`PhoenixConfig::new`] refuses: one market or asset twice.
    pub fn config(
        ballast: &Pubkey,
        accounts: &[AccountInfo],
        env: &impl Env,
    ) -> Result<PhoenixConfig, ProgramError> {
        let [
            trader_account,
            orderbook_0,
            splines_0,
            orderbook_1,
            splines_1,
            orderbook_2,
            splines_2,
        ] = checked::exactly(accounts)?;
        check_trader_account(trader_account, ballast)?;
        let given = [
            (orderbook_0, splines_0),
            (orderbook_1, splines_1),
            (orderbook_2, splines_2),
        ];
        let mut markets = [PhoenixMarket::new([0; 32], [0; 32], 0); MAX_MARKETS];
        let mut pinned: usize = 0;
        let mut ended = false;
        for ((orderbook, splines), market) in given.into_iter().zip(&mut markets) {
            if orderbook.key() == &crate::ID && splines.key() == &crate::ID {
                ended = true;
            } else if ended {
                return Err(PhoenixError::InvalidMarkets.into());
            } else {
                *market = Self::market(*orderbook, *splines, env)?;
                pinned = pinned.saturating_add(1);
            }
        }
        let room = max_positions(*trader_account)?;
        if usize::try_from(room).is_ok_and(|room| room < pinned) {
            return Err(PhoenixError::TooFewPositions.into());
        }
        let markets = markets.get(..pinned).unwrap_or_default();
        Ok(PhoenixConfig::new(*trader_account.key(), markets)?)
    }

    /// The market of `orderbook` and `splines`, checked to be Phoenix's.
    fn market(
        orderbook: AccountInfo,
        splines: AccountInfo,
        env: &impl Env,
    ) -> Result<PhoenixMarket, ProgramError> {
        if !orderbook.is_owned_by(&ETERNAL) {
            return Err(PhoenixError::NotAMarket.into());
        }
        let asset_id = {
            let data = orderbook.try_borrow_data()?;
            if data.get(..ORDERBOOK_DISCRIMINANT.len()) != Some(ORDERBOOK_DISCRIMINANT.as_slice()) {
                return Err(PhoenixError::NotAMarket.into());
            }
            data.get(ORDERBOOK_ASSET_ID)
                .and_then(|bytes| bytes.try_into().ok())
                .map(u32::from_le_bytes)
                .ok_or(PhoenixError::NotAMarket)?
        };
        let phoenixs = env
            .find_program_address(&[SPLINE_SEED, orderbook.key()], &ETERNAL)
            .map(|(address, _)| address);
        if phoenixs.as_ref() != Some(splines.key()) {
            return Err(PhoenixError::NotAMarket.into());
        }
        Ok(PhoenixMarket::new(
            *orderbook.key(),
            *splines.key(),
            asset_id,
        ))
    }
}

/// An order book of a market to pin.
const fn orderbook(name: &'static str, description: &'static str) -> AccountSpec {
    AccountSpec::new(name, description)
}

/// The splines of a market to pin.
const fn splines(name: &'static str, description: &'static str) -> AccountSpec {
    AccountSpec::new(name, description)
}

/// The number of positions a trader account that [`check_trader_account`] accepted has room
/// for.
fn max_positions(info: AccountInfo) -> Result<u32, ProgramError> {
    let data = info.try_borrow_data()?;
    data.get(TRADER_MAX_POSITIONS)
        .and_then(|bytes| bytes.try_into().ok())
        .map(u32::from_le_bytes)
        .ok_or_else(|| PhoenixError::NotTheTrader.into())
}

#[cfg(test)]
mod tests {
    use core::mem::{offset_of, size_of};

    use phoenix_rise_accounts::PhoenixAccount;
    use phoenix_rise_accounts::orderbook::OrderbookHeader;
    use phoenix_rise_accounts::pda::derive_spline_collection_address;
    use phoenix_rise_accounts::trader::TraderHeader;
    use solana_address::Address;

    use super::*;

    #[test]
    fn the_adapter_reads_phoenixs_layouts_where_phoenix_writes_them() {
        assert_eq!(TRADER_DISCRIMINANT, PhoenixAccount::Trader.discriminant());
        assert_eq!(size_of::<TraderHeader>(), TRADER_HEADER_LEN);
        assert_eq!(TRADER_AUTHORITY.start, offset_of!(TraderHeader, authority));
        assert_eq!(TRADER_AUTHORITY.len(), size_of::<Pubkey>());
        assert_eq!(
            TRADER_MAX_POSITIONS.start,
            offset_of!(TraderHeader, max_positions)
        );
        assert_eq!(TRADER_MAX_POSITIONS.len(), size_of::<u32>());
        assert_eq!(
            TRADER_PDA_INDEX_AT,
            offset_of!(TraderHeader, trader_pda_index)
        );
        assert_eq!(
            TRADER_SUBACCOUNT_AT,
            offset_of!(TraderHeader, trader_subaccount_index)
        );

        assert_eq!(
            ORDERBOOK_DISCRIMINANT,
            PhoenixAccount::Orderbook.discriminant()
        );
        assert_eq!(
            ORDERBOOK_ASSET_ID.start,
            offset_of!(OrderbookHeader, asset_id)
        );
        assert_eq!(ORDERBOOK_ASSET_ID.len(), size_of::<u32>());
    }

    #[test]
    fn a_markets_splines_are_at_phoenixs_address_of_its_order_book() {
        let orderbook = [0x51; 32];
        let (address, _) = Address::find_program_address(
            &[SPLINE_SEED, &orderbook],
            &Address::new_from_array(ETERNAL),
        );
        let phoenixs = derive_spline_collection_address(
            &Address::new_from_array(ETERNAL),
            &Address::new_from_array(orderbook),
        );
        assert_eq!(address, phoenixs);
    }
}
