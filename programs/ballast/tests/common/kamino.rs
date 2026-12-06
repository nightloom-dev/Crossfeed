//! The Kamino venue as the program's instructions receive it on the host: the JLP market and
//! its reserves at their real addresses, made-up addresses for everything they record, and
//! klend's layouts built by `klend-interface`.
//!
//! The adapter's unit tests build the same venue (`src/venues/kamino/test_accounts.rs`). Unit
//! tests cannot reach this harness, nor these tests the crate's test modules, so each builds
//! its own from the same layouts.
//!
//! Off-chain a CPI does nothing, so klend creates and changes nothing here: an account klend
//! would create stays empty, and an obligation keeps the data it was built with.

use ballast_program::state::BallastAccount;
use ballast_program::venues::kamino::accounts::LENDING_MARKET_DISCRIMINATOR;
use ballast_program::venues::kamino::{
    FARMS_PROGRAM_ID, JLP_MARKET, JLP_RESERVE, KLEND_PROGRAM_ID, KaminoConfig, PriceChecks,
    SYSVAR_INSTRUCTIONS_ID, SYSVAR_RENT_ID, TOKEN_PROGRAM_ID, USDC_RESERVE,
};
use bytemuck::{Pod, Zeroable};
use klend_interface::state::{LendingMarket, Obligation, PodU128, Reserve, SplDiscriminate};
use pinocchio::pubkey::Pubkey;

use super::fixtures::{ACCOUNT, system_program};
use super::{Account, TestEnv};

/// The account's obligation: klend's default obligation of the Ballast account in the JLP
/// market.
pub const OBLIGATION: Pubkey = [0x0B; 32];
/// The Ballast account's user metadata.
pub const USER_METADATA: Pubkey = [0x3D; 32];
/// The JLP market's authority.
pub const AUTHORITY: Pubkey = [0xA0; 32];

/// The accounts a reserve records, and the Ballast account's accounts in it.
#[derive(Clone, Copy, Debug)]
pub struct ReserveKeys {
    pub reserve: Pubkey,
    pub liquidity_mint: Pubkey,
    pub liquidity_supply_vault: Pubkey,
    pub fee_vault: Pubkey,
    pub collateral_mint: Pubkey,
    pub collateral_supply_vault: Pubkey,
    /// The reserve's farm of its side: collateral for the collateral reserve, debt for the
    /// debt reserve.
    pub farm: Pubkey,
    /// The obligation's account in that farm.
    pub obligation_farm: Pubkey,
    /// The Ballast account's token account of the liquidity mint.
    pub token_account: Pubkey,
    /// The oracles the reserve's refresh takes: Pyth, Switchboard price, Switchboard TWAP and
    /// Scope prices. klend checks them, not Ballast, so each has a key of its own here.
    pub oracles: [Pubkey; 4],
}

/// The collateral reserve: JLP.
pub const JLP: ReserveKeys = ReserveKeys {
    reserve: JLP_RESERVE,
    liquidity_mint: [0x11; 32],
    liquidity_supply_vault: [0x12; 32],
    fee_vault: [0x13; 32],
    collateral_mint: [0x14; 32],
    collateral_supply_vault: [0x15; 32],
    farm: [0x16; 32],
    obligation_farm: [0x17; 32],
    token_account: [0x18; 32],
    oracles: [[0x31; 32], [0x32; 32], [0x33; 32], [0x34; 32]],
};

/// The debt reserve: USDC.
pub const USDC: ReserveKeys = ReserveKeys {
    reserve: USDC_RESERVE,
    liquidity_mint: [0x21; 32],
    liquidity_supply_vault: [0x22; 32],
    fee_vault: [0x23; 32],
    collateral_mint: [0x24; 32],
    collateral_supply_vault: [0x25; 32],
    farm: [0x26; 32],
    obligation_farm: [0x27; 32],
    token_account: [0x28; 32],
    oracles: [[0x41; 32], [0x42; 32], [0x43; 32], [0x44; 32]],
};

/// The configuration the venue pins when it is opened with these accounts.
pub const fn config() -> KaminoConfig {
    KaminoConfig::new(JLP_MARKET, OBLIGATION, JLP_RESERVE, USDC_RESERVE)
}

/// `state` with Kamino opened as the fixtures open it.
pub fn opened(mut state: BallastAccount) -> BallastAccount {
    state.open_venue(&config()).unwrap();
    state
}

/// `key` in `klend-interface`'s key type.
pub fn their<T: Pod>(key: Pubkey) -> T {
    bytemuck::cast(key)
}

/// The JLP market.
pub fn market() -> Account {
    market_with(|_| {})
}

/// The JLP market, `edit`ed.
pub fn market_with(edit: impl FnOnce(&mut LendingMarket)) -> Account {
    let mut market = LendingMarket::zeroed();
    edit(&mut market);
    let data = [
        &LENDING_MARKET_DISCRIMINATOR[..],
        bytemuck::bytes_of(&market),
    ]
    .concat();
    Account::owned(JLP_MARKET, KLEND_PROGRAM_ID, data)
}

/// The reserve of `keys` in the JLP market, writable, with its farm of its side; `edit` then
/// changes klend's fields.
pub fn reserve_with(keys: &ReserveKeys, edit: impl FnOnce(&mut Reserve)) -> Account {
    let mut reserve = Reserve::zeroed();
    reserve.lending_market = their(JLP_MARKET);
    if keys.reserve == JLP_RESERVE {
        reserve.farm_collateral = their(keys.farm);
    } else {
        reserve.farm_debt = their(keys.farm);
    }
    reserve.liquidity.mint_pubkey = their(keys.liquidity_mint);
    reserve.liquidity.supply_vault = their(keys.liquidity_supply_vault);
    reserve.liquidity.fee_vault = their(keys.fee_vault);
    reserve.liquidity.token_program = their(TOKEN_PROGRAM_ID);
    reserve.collateral.mint_pubkey = their(keys.collateral_mint);
    reserve.collateral.supply_vault = their(keys.collateral_supply_vault);
    edit(&mut reserve);
    let data = [
        Reserve::SPL_DISCRIMINATOR_SLICE,
        bytemuck::bytes_of(&reserve),
    ]
    .concat();
    Account::owned(keys.reserve, KLEND_PROGRAM_ID, data).writable()
}

/// The reserve of `keys`, as [`reserve_with`] builds it.
pub fn reserve(keys: &ReserveKeys) -> Account {
    reserve_with(keys, |_| {})
}

/// The Ballast account's obligation in the JLP market, writable, with no position; `edit` then
/// changes klend's fields.
pub fn obligation_with(edit: impl FnOnce(&mut Obligation)) -> Account {
    let mut obligation = Obligation::zeroed();
    obligation.lending_market = their(JLP_MARKET);
    obligation.owner = their(ACCOUNT);
    edit(&mut obligation);
    let data = [
        Obligation::SPL_DISCRIMINATOR_SLICE,
        bytemuck::bytes_of(&obligation),
    ]
    .concat();
    Account::owned(OBLIGATION, KLEND_PROGRAM_ID, data).writable()
}

/// The programs and the sysvar of `accounts::Programs`, in its order.
pub fn programs() -> Vec<Account> {
    vec![
        Account::program(KLEND_PROGRAM_ID),
        Account::program(TOKEN_PROGRAM_ID),
        Account::program(FARMS_PROGRAM_ID),
        Account::sysvar(SYSVAR_INSTRUCTIONS_ID, 16),
    ]
}

/// The farm of `keys`, writable.
fn farm(keys: &ReserveKeys) -> Account {
    Account::owned(keys.farm, FARMS_PROGRAM_ID, vec![0; 64]).writable()
}

/// The accounts of `accounts::Open`, in its order, before the venue is opened: what klend
/// creates holds nothing yet.
pub fn open() -> Vec<Account> {
    let to_create = |key| Account::nothing(key).writable();
    vec![
        market(),
        Account::nothing(AUTHORITY),
        reserve(&JLP),
        farm(&JLP),
        to_create(JLP.obligation_farm),
        reserve(&USDC),
        farm(&USDC),
        to_create(USDC.obligation_farm),
        to_create(OBLIGATION),
        to_create(USER_METADATA),
        Account::sysvar(SYSVAR_RENT_ID, 17),
        system_program(),
    ]
}

/// Where the obligation is in [`open`].
pub const OPEN_OBLIGATION: usize = 8;

/// One dollar in klend's scaled values (`_sf`): 2^60.
pub const DOLLAR: u128 = 1 << 60;

/// What klend values an obligation at, in whole dollars.
#[derive(Clone, Copy, Debug)]
pub struct Values {
    /// The deposits' value.
    pub collateral: u128,
    /// The debt's value, adjusted by the borrow factor.
    pub debt: u128,
    /// The debt klend lets the obligation borrow up to.
    pub allowed: u128,
    /// The debt at which klend liquidates.
    pub liquidation: u128,
}

/// An obligation inside the fixtures' envelope: $10,000 of collateral and $4,000 of debt, 40%
/// against a borrow cap of 50%; liquidated at $8,000, so 50% of the way against a trigger of
/// 75%.
pub const HEALTHY: Values = Values {
    collateral: 10_000,
    debt: 4_000,
    allowed: 7_000,
    liquidation: 8_000,
};

/// The account's obligation as an operation finds it: a deposit in the JLP reserve, a borrow
/// from the USDC reserve unless `values` has no debt, refreshed in [`TestEnv::SLOT`] with
/// every price check and valued at `values`; `edit` then changes klend's fields. Off-chain
/// klend changes nothing, so this is also the obligation an instruction reads after its
/// operation.
pub fn obligation_at(values: Values, edit: impl FnOnce(&mut Obligation)) -> Account {
    obligation_with(|obligation| {
        obligation.last_update.slot = TestEnv::SLOT;
        obligation.last_update.price_status = PriceChecks::ALL.bits();
        obligation.deposits[0].deposit_reserve = their(JLP_RESERVE);
        obligation.deposits[0].deposited_amount = 1_000_000;
        if values.debt > 0 {
            obligation.borrows[0].borrow_reserve = their(USDC_RESERVE);
        }
        let sf = |dollars: u128| PodU128::from_primitive(dollars * DOLLAR);
        obligation.deposited_value_sf = sf(values.collateral);
        obligation.borrow_factor_adjusted_debt_value_sf = sf(values.debt);
        obligation.allowed_borrow_value_sf = sf(values.allowed);
        obligation.unhealthy_borrow_value_sf = sf(values.liquidation);
        edit(obligation);
    })
}

/// An oracle of a reserve.
fn oracle(key: Pubkey) -> Account {
    Account::owned(key, [0x5C; 32], vec![0; 8])
}

/// The accounts of `accounts::Refresh`, in its order, with `obligation`.
pub fn refresh_with(obligation: Account) -> Vec<Account> {
    refresh_of(obligation, reserve(&USDC))
}

/// The accounts of `accounts::Refresh`, in its order, with `obligation` and `debt_reserve`, a
/// reserve at [`USDC_RESERVE`] as [`reserve_with`] builds one.
pub fn refresh_of(obligation: Account, debt_reserve: Account) -> Vec<Account> {
    refresh_in(market(), obligation, debt_reserve)
}

/// [`refresh_of`], in `market`, a market at [`JLP_MARKET`] as [`market_with`] builds one.
pub fn refresh_in(market: Account, obligation: Account, debt_reserve: Account) -> Vec<Account> {
    [
        vec![market, obligation, reserve(&JLP)],
        JLP.oracles.map(oracle).to_vec(),
        vec![debt_reserve],
        USDC.oracles.map(oracle).to_vec(),
    ]
    .concat()
}

/// The accounts of `accounts::Refresh`, with a [`HEALTHY`] obligation.
pub fn refresh() -> Vec<Account> {
    refresh_with(obligation_at(HEALTHY, |_| {}))
}

/// The Ballast account's token account of the token of `keys`, holding `amount`.
pub fn token_account(keys: &ReserveKeys, amount: u64) -> Account {
    Account::token(keys.token_account, keys.liquidity_mint, ACCOUNT, amount)
}

/// The obligation's account in the farm of `keys`, writable.
fn obligation_farm(keys: &ReserveKeys) -> Account {
    Account::owned(keys.obligation_farm, FARMS_PROGRAM_ID, vec![0; 64]).writable()
}

/// A vault of the reserve of `keys` holding its `mint`, writable.
fn vault(key: Pubkey, mint: Pubkey) -> Account {
    Account::token(key, mint, AUTHORITY, 1_000_000_000)
}

/// The accounts of `accounts::Collateral`, in its order: the JLP reserve's.
pub fn collateral() -> Vec<Account> {
    vec![
        Account::nothing(AUTHORITY),
        Account::mint(JLP.liquidity_mint),
        vault(JLP.liquidity_supply_vault, JLP.liquidity_mint),
        Account::mint(JLP.collateral_mint).writable(),
        vault(JLP.collateral_supply_vault, JLP.collateral_mint),
        token_account(&JLP, 5_000_000),
        obligation_farm(&JLP),
        farm(&JLP),
    ]
}

/// Where the account's token account is in [`collateral`] and in [`debt`].
pub const COLLATERAL_TOKEN_ACCOUNT: usize = 5;
pub const DEBT_TOKEN_ACCOUNT: usize = 4;

/// The accounts of `accounts::Debt`, in its order: the USDC reserve's.
pub fn debt() -> Vec<Account> {
    debt_of(&USDC)
}

/// The accounts of `accounts::Debt`, in its order, for the debt reserve of `keys`.
pub fn debt_of(keys: &ReserveKeys) -> Vec<Account> {
    vec![
        Account::nothing(AUTHORITY),
        Account::mint(keys.liquidity_mint),
        vault(keys.liquidity_supply_vault, keys.liquidity_mint),
        vault(keys.fee_vault, keys.liquidity_mint),
        token_account(keys, 5_000_000),
        obligation_farm(keys),
        farm(keys),
    ]
}
