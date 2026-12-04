//! Accounts as an instruction receives them, for the adapter's host tests, and a venue made of
//! them.
//!
//! Pinocchio builds an `AccountInfo` only from the buffer the runtime hands a program. This
//! module lays accounts out in that buffer, in the loader's aligned format, and lets Pinocchio
//! parse it exactly as the entrypoint does: the same approach as `tests/common/mod.rs`, which
//! unit tests cannot reach.
//!
//! The venue is the JLP market's market and reserves at their real addresses, with made-up
//! addresses for everything they record, and klend's layouts built by `klend-interface`.
#![allow(
    unsafe_code,
    clippy::arithmetic_side_effects,
    reason = "test harness: it builds the input buffer itself, so a bad offset is a harness bug \
              and panics"
)]

use core::mem::MaybeUninit;

use bytemuck::Pod;
use pinocchio::account_info::{AccountInfo, MAX_PERMITTED_DATA_INCREASE};
use pinocchio::pubkey::Pubkey;

use super::accounts::LENDING_MARKET_DISCRIMINATOR;
use super::obligation::tests::obligation_data;
use super::reserve::tests::reserve_data;
use super::{
    FARMS_PROGRAM_ID, FarmKind, JLP_MARKET, JLP_RESERVE, KLEND_PROGRAM_ID, KaminoConfig,
    SYSTEM_PROGRAM_ID, SYSVAR_INSTRUCTIONS_ID, SYSVAR_RENT_ID, TOKEN_PROGRAM_ID, USDC_RESERVE,
};
use crate::state::{BallastAccount, DISCRIMINATOR, VERSION};

/// Marks an account entry that is not a duplicate of an earlier one.
const NON_DUP_MARKER: u8 = u8::MAX;
/// Accounts Pinocchio parses at most here.
const MAX_ACCOUNTS: usize = 64;
/// The size of an SPL Token account.
const TOKEN_ACCOUNT_LEN: usize = 165;
/// The size of an SPL Token mint.
const MINT_LEN: usize = 82;

/// An account as an instruction receives it.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(super) struct Account {
    pub(super) key: Pubkey,
    pub(super) owner: Pubkey,
    pub(super) lamports: u64,
    pub(super) data: Vec<u8>,
    pub(super) signer: bool,
    pub(super) writable: bool,
    pub(super) executable: bool,
}

impl Account {
    /// An account owned by `owner` holding `data`, neither signing nor writable.
    pub(super) fn owned(key: Pubkey, owner: Pubkey, data: Vec<u8>) -> Self {
        Self {
            key,
            owner,
            lamports: 1_000_000_000,
            data,
            signer: false,
            writable: false,
            executable: false,
        }
    }

    /// A program account.
    pub(super) fn program(key: Pubkey) -> Self {
        Self {
            executable: true,
            ..Self::owned(key, [0xEE; 32], Vec::new())
        }
    }

    /// A System Program account with no data: a wallet, or an account not created yet.
    pub(super) fn empty(key: Pubkey) -> Self {
        Self::owned(key, SYSTEM_PROGRAM_ID, Vec::new())
    }

    /// A writable SPL Token account of `mint`, owned by `owner`.
    pub(super) fn token(key: Pubkey, mint: Pubkey, owner: Pubkey) -> Self {
        let mut data = vec![0; TOKEN_ACCOUNT_LEN];
        data[..32].copy_from_slice(&mint);
        data[32..64].copy_from_slice(&owner);
        data[108] = 1; // initialized
        Self::owned(key, TOKEN_PROGRAM_ID, data).writable()
    }

    /// An SPL Token mint.
    pub(super) fn mint(key: Pubkey) -> Self {
        Self::owned(key, TOKEN_PROGRAM_ID, vec![0; MINT_LEN])
    }

    /// The Ballast account [`ballast_state`] describes, at `key`, writable.
    pub(super) fn ballast(key: Pubkey) -> Self {
        Self::owned(
            key,
            crate::ID,
            bytemuck::bytes_of(&ballast_state()).to_vec(),
        )
        .writable()
    }

    pub(super) fn signer(mut self) -> Self {
        self.signer = true;
        self
    }

    pub(super) fn writable(mut self) -> Self {
        self.writable = true;
        self
    }
}

/// `key` in `klend-interface`'s key type.
pub(super) fn their<T: Pod>(key: Pubkey) -> T {
    bytemuck::cast(key)
}

/// Accounts in the loader's buffer, and Pinocchio's view of them.
pub(super) struct Accounts {
    /// Holds the accounts; the infos point into it. Never resized after they are made.
    _buffer: Vec<u64>,
    infos: Vec<AccountInfo>,
}

impl Accounts {
    /// Lays out `accounts` as the loader does and parses them as the entrypoint does.
    pub(super) fn new(accounts: impl IntoIterator<Item = Account>) -> Self {
        let accounts: Vec<Account> = accounts.into_iter().collect();
        let mut buffer = serialize(&accounts);
        let input = buffer.as_mut_ptr().cast::<u8>();
        let mut infos = [const { MaybeUninit::<AccountInfo>::uninit() }; MAX_ACCOUNTS];
        // SAFETY: `input` is a buffer in the loader's aligned format, written by `serialize`,
        // 8-byte aligned because it is a `Vec<u64>`. It is kept in `_buffer`, which is never
        // resized, so it lives and stays in place as long as the infos.
        let (_, count, _) =
            unsafe { pinocchio::entrypoint::deserialize::<MAX_ACCOUNTS>(input, &mut infos) };
        let infos = infos[..count]
            .iter()
            // SAFETY: `deserialize` initialised the first `count` entries.
            .map(|info| unsafe { info.assume_init() })
            .collect();
        Self {
            _buffer: buffer,
            infos,
        }
    }

    /// The accounts, as an instruction's handler receives them.
    pub(super) fn infos(&self) -> &[AccountInfo] {
        &self.infos
    }
}

/// Lays out accounts, each listed once, then empty instruction data and a program id, as the
/// loader does.
fn serialize(accounts: &[Account]) -> Vec<u64> {
    let mut bytes = Vec::new();
    bytes.extend_from_slice(&(accounts.len() as u64).to_le_bytes());
    for account in accounts {
        bytes.push(NON_DUP_MARKER);
        bytes.push(u8::from(account.signer));
        bytes.push(u8::from(account.writable));
        bytes.push(u8::from(account.executable));
        bytes.extend_from_slice(&[0; 4]);
        bytes.extend_from_slice(&account.key);
        bytes.extend_from_slice(&account.owner);
        bytes.extend_from_slice(&account.lamports.to_le_bytes());
        bytes.extend_from_slice(&(account.data.len() as u64).to_le_bytes());
        bytes.extend_from_slice(&account.data);
        bytes.resize(bytes.len() + MAX_PERMITTED_DATA_INCREASE, 0);
        bytes.resize(bytes.len().next_multiple_of(8), 0);
        bytes.extend_from_slice(&u64::MAX.to_le_bytes()); // rent epoch
    }
    bytes.extend_from_slice(&0u64.to_le_bytes()); // no instruction data
    bytes.extend_from_slice(&crate::ID);
    let mut buffer = vec![0u64; bytes.len().div_ceil(8)];
    bytemuck::cast_slice_mut::<u64, u8>(&mut buffer)[..bytes.len()].copy_from_slice(&bytes);
    buffer
}

/// The wallet that owns the Ballast account and pays rent.
pub(super) const WALLET: Pubkey = [0x0A; 32];
/// The Ballast account: the PDA.
pub(super) const PDA: Pubkey = [0xBA; 32];
/// The PDA's obligation.
pub(super) const OBLIGATION: Pubkey = [0x0B; 32];
/// The PDA's user metadata.
pub(super) const USER_METADATA: Pubkey = [0x3D; 32];
/// The market's authority.
pub(super) const AUTHORITY: Pubkey = [0xA0; 32];

/// The state of the Ballast account of [`WALLET`]: index 3, bump 251.
pub(super) fn ballast_state() -> BallastAccount {
    let mut state = <BallastAccount as bytemuck::Zeroable>::zeroed();
    state.discriminator = DISCRIMINATOR;
    state.version = VERSION;
    state.bump = 251;
    state.index = 3.into();
    state.owner = WALLET;
    state
}

/// The accounts a reserve records, the oracle its refresh reads, and the PDA's accounts in it.
#[derive(Clone, Copy, Debug)]
pub(super) struct ReserveKeys {
    pub(super) reserve: Pubkey,
    pub(super) scope_prices: Pubkey,
    pub(super) liquidity_mint: Pubkey,
    pub(super) liquidity_supply_vault: Pubkey,
    pub(super) fee_vault: Pubkey,
    pub(super) collateral_mint: Pubkey,
    pub(super) collateral_supply_vault: Pubkey,
    /// The reserve's farm of its side.
    pub(super) farm: Pubkey,
    /// The obligation's account in that farm.
    pub(super) obligation_farm: Pubkey,
    /// The PDA's token account of the liquidity mint.
    pub(super) token_account: Pubkey,
    /// The farm the reserve's farm records for its side.
    pub(super) farm_kind: FarmKind,
}

/// The collateral reserve's accounts.
pub(super) const JLP: ReserveKeys = ReserveKeys {
    reserve: JLP_RESERVE,
    scope_prices: [0x50; 32],
    liquidity_mint: [0x11; 32],
    liquidity_supply_vault: [0x12; 32],
    fee_vault: [0x13; 32],
    collateral_mint: [0x14; 32],
    collateral_supply_vault: [0x15; 32],
    farm: [0x16; 32],
    obligation_farm: [0x17; 32],
    token_account: [0x18; 32],
    farm_kind: FarmKind::Collateral,
};

/// The debt reserve's accounts.
pub(super) const USDC: ReserveKeys = ReserveKeys {
    reserve: USDC_RESERVE,
    scope_prices: [0x60; 32],
    liquidity_mint: [0x21; 32],
    liquidity_supply_vault: [0x22; 32],
    fee_vault: [0x23; 32],
    collateral_mint: [0x24; 32],
    collateral_supply_vault: [0x25; 32],
    farm: [0x26; 32],
    obligation_farm: [0x27; 32],
    token_account: [0x28; 32],
    farm_kind: FarmKind::Debt,
};

/// The venue's configuration.
pub(super) const fn config() -> KaminoConfig {
    KaminoConfig::new(JLP_MARKET, OBLIGATION, JLP_RESERVE, USDC_RESERVE)
}

/// The JLP market's account.
pub(super) fn market() -> Account {
    let mut data = vec![0; 8 + 4656];
    data[..8].copy_from_slice(&LENDING_MARKET_DISCRIMINATOR);
    Account::owned(JLP_MARKET, KLEND_PROGRAM_ID, data)
}

/// The reserve of `keys`, writable, in the JLP market, with its farm if `farm`.
pub(super) fn reserve(keys: &ReserveKeys, farm: bool) -> Account {
    reserve_with(keys, farm, |_| {})
}

/// The reserve of [`reserve`], with `edit` made to klend's fields.
pub(super) fn reserve_with(
    keys: &ReserveKeys,
    farm: bool,
    edit: impl FnOnce(&mut klend_interface::state::Reserve),
) -> Account {
    let data = reserve_data(|reserve| {
        reserve.lending_market = their(JLP_MARKET);
        if farm {
            match keys.farm_kind {
                FarmKind::Collateral => reserve.farm_collateral = their(keys.farm),
                FarmKind::Debt => reserve.farm_debt = their(keys.farm),
            }
        }
        reserve.liquidity.mint_pubkey = their(keys.liquidity_mint);
        reserve.liquidity.supply_vault = their(keys.liquidity_supply_vault);
        reserve.liquidity.fee_vault = their(keys.fee_vault);
        reserve.liquidity.token_program = their(TOKEN_PROGRAM_ID);
        reserve.collateral.mint_pubkey = their(keys.collateral_mint);
        reserve.collateral.supply_vault = their(keys.collateral_supply_vault);
        edit(reserve);
    });
    Account::owned(keys.reserve, KLEND_PROGRAM_ID, data).writable()
}

/// The PDA's obligation, writable, with a deposit in the collateral reserve and a borrow from
/// the debt reserve as asked.
pub(super) fn obligation(deposit: bool, borrow: bool) -> Account {
    obligation_with(|obligation| {
        if deposit {
            obligation.deposits[0].deposit_reserve = their(JLP_RESERVE);
            obligation.deposits[0].deposited_amount = 1_000;
        }
        if borrow {
            obligation.borrows[0].borrow_reserve = their(USDC_RESERVE);
        }
    })
}

/// The PDA's obligation, writable, with no position and `edit` made to klend's fields.
pub(super) fn obligation_with(
    edit: impl FnOnce(&mut klend_interface::state::Obligation),
) -> Account {
    let data = obligation_data(|obligation| {
        obligation.lending_market = their(JLP_MARKET);
        obligation.owner = their(PDA);
        edit(obligation);
    });
    Account::owned(OBLIGATION, KLEND_PROGRAM_ID, data).writable()
}

/// The klend program, in the place of an absent account.
pub(super) fn absent() -> Account {
    Account::program(KLEND_PROGRAM_ID)
}

/// The programs and the sysvar, in the order of `accounts::Programs`.
pub(super) fn program_accounts() -> Vec<Account> {
    vec![
        Account::program(KLEND_PROGRAM_ID),
        Account::program(TOKEN_PROGRAM_ID),
        Account::program(FARMS_PROGRAM_ID),
        Account::owned(SYSVAR_INSTRUCTIONS_ID, [0x5E; 32], vec![0; 16]),
    ]
}

/// The accounts of `accounts::Refresh`, in its order: an obligation with a deposit and a borrow,
/// and reserves that read a Scope price only.
pub(super) fn refresh_accounts() -> Vec<Account> {
    let scope = |key| Account::owned(key, [0x5C; 32], vec![0; 8]);
    vec![
        market(),
        obligation(true, true),
        reserve(&JLP, true),
        absent(),
        absent(),
        absent(),
        scope(JLP.scope_prices),
        reserve(&USDC, true),
        absent(),
        absent(),
        absent(),
        scope(USDC.scope_prices),
    ]
}

/// The obligation's account in the farm of `keys`, and the farm.
fn farm_accounts(keys: &ReserveKeys) -> [Account; 2] {
    [
        Account::owned(keys.obligation_farm, FARMS_PROGRAM_ID, vec![0; 64]).writable(),
        Account::owned(keys.farm, FARMS_PROGRAM_ID, vec![0; 64]).writable(),
    ]
}

/// The accounts of `accounts::Collateral`, in its order.
pub(super) fn collateral_accounts() -> Vec<Account> {
    let [obligation_farm, farm] = farm_accounts(&JLP);
    vec![
        Account::empty(AUTHORITY),
        Account::mint(JLP.liquidity_mint),
        Account::token(JLP.liquidity_supply_vault, JLP.liquidity_mint, AUTHORITY),
        Account::mint(JLP.collateral_mint).writable(),
        Account::token(JLP.collateral_supply_vault, JLP.collateral_mint, AUTHORITY),
        Account::token(JLP.token_account, JLP.liquidity_mint, PDA),
        obligation_farm,
        farm,
    ]
}

/// The accounts of `accounts::Debt`, in its order.
pub(super) fn debt_accounts() -> Vec<Account> {
    let [obligation_farm, farm] = farm_accounts(&USDC);
    vec![
        Account::empty(AUTHORITY),
        Account::mint(USDC.liquidity_mint),
        Account::token(USDC.liquidity_supply_vault, USDC.liquidity_mint, AUTHORITY),
        Account::token(USDC.fee_vault, USDC.liquidity_mint, AUTHORITY),
        Account::token(USDC.token_account, USDC.liquidity_mint, PDA),
        obligation_farm,
        farm,
    ]
}

/// The accounts of `accounts::Open`, in its order: nothing created yet.
pub(super) fn open_accounts() -> Vec<Account> {
    let to_create = |key| Account::empty(key).writable();
    vec![
        market(),
        Account::empty(AUTHORITY),
        reserve(&JLP, true),
        Account::owned(JLP.farm, FARMS_PROGRAM_ID, vec![0; 64]).writable(),
        to_create(JLP.obligation_farm),
        reserve(&USDC, true),
        Account::owned(USDC.farm, FARMS_PROGRAM_ID, vec![0; 64]).writable(),
        to_create(USDC.obligation_farm),
        to_create(OBLIGATION),
        to_create(USER_METADATA),
        Account::owned(SYSVAR_RENT_ID, [0x5E; 32], vec![0; 17]),
        Account::program(SYSTEM_PROGRAM_ID),
    ]
}

/// Where each group starts in [`operation_accounts`].
pub(super) mod at {
    /// The Ballast account.
    pub(in super::super) const BALLAST: usize = 0;
    /// `accounts::Programs`.
    pub(in super::super) const PROGRAMS: usize = 1;
    /// `accounts::Refresh`.
    pub(in super::super) const REFRESH: usize = 5;
    /// `accounts::Collateral`.
    pub(in super::super) const COLLATERAL: usize = 17;
    /// `accounts::Debt`.
    pub(in super::super) const DEBT: usize = 25;
    /// The end.
    pub(in super::super) const END: usize = 32;
}

/// Every account of an operation, group after group: the Ballast account, then the accounts
/// of `accounts::Programs`, `Refresh`, `Collateral` and `Debt`.
pub(super) fn operation_accounts() -> Vec<Account> {
    [
        vec![Account::ballast(PDA)],
        program_accounts(),
        refresh_accounts(),
        collateral_accounts(),
        debt_accounts(),
    ]
    .concat()
}

/// The accounts that open the venue: the wallet paying, the Ballast account, then the accounts
/// of `accounts::Programs` and `Open`.
pub(super) fn opening_accounts() -> Vec<Account> {
    [
        vec![
            Account::empty(WALLET).signer().writable(),
            Account::ballast(PDA),
        ],
        program_accounts(),
        open_accounts(),
    ]
    .concat()
}
