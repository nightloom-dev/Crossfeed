//! klend's instructions, encoded in place: the instruction data in a fixed-size array, and the
//! account list with its writable and signer flags in a fixed-size array, with no heap.
//!
//! Each encoder takes the same accounts and arguments as the `klend-interface` builder of the
//! same name, less what Ballast never uses, and the tests compare the two byte for byte. What
//! Ballast never uses: a referrer (so `refresh_obligation` never takes referrer token states),
//! a user lookup table, an obligation other than klend's default one (tag 0, id 0), and the
//! collateral-token destination of a deposit or withdrawal.
//!
//! An optional account that is absent is the klend program, read-only: Anchor 0.29's
//! convention, which klend follows.

use pinocchio::instruction::{AccountMeta, Instruction};
use pinocchio::pubkey::Pubkey;

use super::{
    FARMS_PROGRAM_ID, FarmKind, KLEND_PROGRAM_ID, NO_KEY, SYSTEM_PROGRAM_ID,
    SYSVAR_INSTRUCTIONS_ID, SYSVAR_RENT_ID, TOKEN_PROGRAM_ID,
};

/// Anchor's instruction discriminators: the first 8 bytes of `sha256("global:<name>")`.
pub mod discriminator {
    /// `refresh_reserve`.
    pub const REFRESH_RESERVE: [u8; 8] = [0x02, 0xda, 0x8a, 0xeb, 0x4f, 0xc9, 0x19, 0x66];
    /// `refresh_obligation`.
    pub const REFRESH_OBLIGATION: [u8; 8] = [0x21, 0x84, 0x93, 0xe4, 0x97, 0xc0, 0x48, 0x59];
    /// `refresh_reserves_batch`: Ballast never sends it, and lets a keeper send it beside a
    /// remedy (`crate::guard`).
    pub const REFRESH_RESERVES_BATCH: [u8; 8] = [0x90, 0x6e, 0x1a, 0x67, 0xa2, 0xcc, 0xfc, 0x93];
    /// `init_user_metadata`.
    pub const INIT_USER_METADATA: [u8; 8] = [0x75, 0xa9, 0xb0, 0x45, 0xc5, 0x17, 0x0f, 0xa2];
    /// `init_obligation`.
    pub const INIT_OBLIGATION: [u8; 8] = [0xfb, 0x0a, 0xe7, 0x4c, 0x1b, 0x0b, 0x9f, 0x60];
    /// `init_obligation_farms_for_reserve`.
    pub const INIT_OBLIGATION_FARMS_FOR_RESERVE: [u8; 8] =
        [0x88, 0x3f, 0x0f, 0xba, 0xd3, 0x98, 0xa8, 0xa4];
    /// `deposit_reserve_liquidity_and_obligation_collateral_v2`.
    pub const DEPOSIT_RESERVE_LIQUIDITY_AND_OBLIGATION_COLLATERAL_V2: [u8; 8] =
        [0xd8, 0xe0, 0xbf, 0x1b, 0xcc, 0x97, 0x66, 0xaf];
    /// `borrow_obligation_liquidity_v2`.
    pub const BORROW_OBLIGATION_LIQUIDITY_V2: [u8; 8] =
        [0xa1, 0x80, 0x8f, 0xf5, 0xab, 0xc7, 0xc2, 0x06];
    /// `repay_obligation_liquidity_v2`.
    pub const REPAY_OBLIGATION_LIQUIDITY_V2: [u8; 8] =
        [0x74, 0xae, 0xd5, 0x4c, 0xb4, 0x35, 0xd2, 0x90];
    /// `withdraw_obligation_collateral_and_redeem_reserve_collateral_v2`.
    pub const WITHDRAW_OBLIGATION_COLLATERAL_AND_REDEEM_RESERVE_COLLATERAL_V2: [u8; 8] =
        [0xeb, 0x34, 0x77, 0x98, 0x95, 0xc5, 0x14, 0x07];
}

use discriminator::{
    BORROW_OBLIGATION_LIQUIDITY_V2, DEPOSIT_RESERVE_LIQUIDITY_AND_OBLIGATION_COLLATERAL_V2,
    INIT_OBLIGATION, INIT_OBLIGATION_FARMS_FOR_RESERVE, INIT_USER_METADATA, REFRESH_OBLIGATION,
    REFRESH_RESERVE, REPAY_OBLIGATION_LIQUIDITY_V2,
    WITHDRAW_OBLIGATION_COLLATERAL_AND_REDEEM_RESERVE_COLLATERAL_V2,
};

/// The kind of obligation Ballast opens: klend's default (`tag` 0), which takes no seed
/// accounts.
pub const OBLIGATION_TAG: u8 = 0;
/// The obligation's id among the owner's default obligations in a market: the first.
pub const OBLIGATION_ID: u8 = 0;

/// The account klend reads as an absent optional account: the klend program, read-only.
const ABSENT: AccountMeta<'static> = AccountMeta::readonly(&KLEND_PROGRAM_ID);

/// A klend instruction: data and accounts, encoded in place.
#[derive(Clone, Debug)]
pub struct KlendInstruction<'a, const ACCOUNTS: usize, const DATA: usize> {
    data: [u8; DATA],
    accounts: [AccountMeta<'a>; ACCOUNTS],
    /// How many of `accounts` the instruction takes, from the first. The rest are unused.
    len: usize,
}

impl<'a, const ACCOUNTS: usize, const DATA: usize> KlendInstruction<'a, ACCOUNTS, DATA> {
    /// An instruction that takes every account of `accounts`.
    const fn new(data: [u8; DATA], accounts: [AccountMeta<'a>; ACCOUNTS]) -> Self {
        Self {
            data,
            accounts,
            len: ACCOUNTS,
        }
    }

    /// An instruction that takes the first `len` accounts of `accounts`.
    const fn first(data: [u8; DATA], accounts: [AccountMeta<'a>; ACCOUNTS], len: usize) -> Self {
        Self {
            data,
            accounts,
            len,
        }
    }

    /// The instruction data: the discriminator, then the arguments in Borsh.
    #[must_use]
    pub const fn data(&self) -> &[u8; DATA] {
        &self.data
    }

    /// The accounts, in klend's order.
    #[must_use]
    pub fn accounts(&self) -> &[AccountMeta<'a>] {
        // `len` never exceeds `ACCOUNTS`: only this module sets it. An empty list would make
        // klend refuse the instruction rather than run it with the wrong accounts.
        self.accounts.get(..self.len).unwrap_or(&[])
    }

    /// The instruction, addressed to klend.
    #[must_use]
    pub fn instruction(&self) -> Instruction<'a, '_, 'static, '_> {
        Instruction {
            program_id: &KLEND_PROGRAM_ID,
            data: &self.data,
            accounts: self.accounts(),
        }
    }
}

/// An optional read-only account.
fn optional(key: Option<&Pubkey>) -> AccountMeta<'_> {
    AccountMeta::readonly(key.unwrap_or(&KLEND_PROGRAM_ID))
}

/// An optional writable account: read-only when absent, as klend's builders mark it.
fn optional_writable(key: Option<&Pubkey>) -> AccountMeta<'_> {
    key.map_or(ABSENT, AccountMeta::writable)
}

/// The discriminator followed by one `u64` argument.
fn with_u64(discriminator: [u8; 8], value: u64) -> [u8; 16] {
    bytemuck::must_cast([discriminator, value.to_le_bytes()])
}

/// The discriminator followed by one-byte arguments: `DATA` is 8 plus their number.
fn with_bytes<const DATA: usize>(discriminator: [u8; 8], arguments: &[u8]) -> [u8; DATA] {
    let mut data = [0; DATA];
    for (byte, value) in data.iter_mut().zip(discriminator.iter().chain(arguments)) {
        *byte = *value;
    }
    data
}

/// An obligation's accounts in a reserve's farm. A reserve without a farm takes none.
#[derive(Clone, Copy, Debug)]
pub struct FarmKeys<'a> {
    /// The obligation's account in the farm (Kamino Farms' user state).
    pub obligation_farm_user_state: &'a Pubkey,
    /// The farm (Kamino Farms' farm state) the reserve records for the operation's side.
    pub reserve_farm_state: &'a Pubkey,
}

impl<'a> FarmKeys<'a> {
    /// The two farm accounts of a `_v2` operation, writable, or absent.
    fn metas(farms: Option<&Self>) -> [AccountMeta<'a>; 2] {
        [
            optional_writable(farms.map(|farms| farms.obligation_farm_user_state)),
            optional_writable(farms.map(|farms| farms.reserve_farm_state)),
        ]
    }
}

/// The accounts of `refresh_reserve`.
#[derive(Clone, Copy, Debug)]
pub struct RefreshReserveKeys<'a> {
    /// The reserve.
    pub reserve: &'a Pubkey,
    /// Its lending market.
    pub lending_market: &'a Pubkey,
    /// Its Pyth price account, if it reads one.
    pub pyth_oracle: Option<&'a Pubkey>,
    /// Its Switchboard price account, if it reads one.
    pub switchboard_price_oracle: Option<&'a Pubkey>,
    /// Its Switchboard TWAP account, if it reads one.
    pub switchboard_twap_oracle: Option<&'a Pubkey>,
    /// Its Scope prices account, if it reads one.
    pub scope_prices: Option<&'a Pubkey>,
}

/// `refresh_reserve`: accrues the reserve's interest and reads its price. Anyone may call it.
#[must_use]
pub fn refresh_reserve<'a>(keys: &RefreshReserveKeys<'a>) -> KlendInstruction<'a, 6, 8> {
    KlendInstruction::new(
        REFRESH_RESERVE,
        [
            AccountMeta::writable(keys.reserve),
            AccountMeta::readonly(keys.lending_market),
            optional(keys.pyth_oracle),
            optional(keys.switchboard_price_oracle),
            optional(keys.switchboard_twap_oracle),
            optional(keys.scope_prices),
        ],
    )
}

/// `refresh_obligation`: values the obligation's positions at its reserves' prices. Anyone
/// may call it.
///
/// klend takes the reserve of every deposit, then of every borrow, in the obligation's order
/// and nothing else (no referrer). A Ballast obligation has at most one of each, so
/// `deposit_reserve` and `borrow_reserve` are the reserves of its positions, if it has them.
#[must_use]
pub fn refresh_obligation<'a>(
    lending_market: &'a Pubkey,
    obligation: &'a Pubkey,
    deposit_reserve: Option<&'a Pubkey>,
    borrow_reserve: Option<&'a Pubkey>,
) -> KlendInstruction<'a, 4, 8> {
    let market = AccountMeta::readonly(lending_market);
    let obligation = AccountMeta::writable(obligation);
    // klend loads the reserves to change them, so they are passed writable.
    match (deposit_reserve, borrow_reserve) {
        (Some(deposit), Some(borrow)) => KlendInstruction::new(
            REFRESH_OBLIGATION,
            [
                market,
                obligation,
                AccountMeta::writable(deposit),
                AccountMeta::writable(borrow),
            ],
        ),
        (Some(reserve), None) | (None, Some(reserve)) => KlendInstruction::first(
            REFRESH_OBLIGATION,
            [market, obligation, AccountMeta::writable(reserve), ABSENT],
            3,
        ),
        (None, None) => {
            KlendInstruction::first(REFRESH_OBLIGATION, [market, obligation, ABSENT, ABSENT], 2)
        }
    }
}

/// The accounts of `init_user_metadata`.
#[derive(Clone, Copy, Debug)]
pub struct InitUserMetadataKeys<'a> {
    /// The owner the metadata is for: the PDA, signing.
    pub owner: &'a Pubkey,
    /// Pays the rent: signing, writable.
    pub fee_payer: &'a Pubkey,
    /// The metadata account klend creates: its PDA of `["user_meta", owner]`.
    pub user_metadata: &'a Pubkey,
}

/// `init_user_metadata`, with no referrer and no lookup table: creates the owner's user
/// metadata, which klend requires before an obligation.
#[must_use]
pub fn init_user_metadata<'a>(keys: &InitUserMetadataKeys<'a>) -> KlendInstruction<'a, 6, 40> {
    let [first, second, third, fourth] = bytemuck::must_cast::<Pubkey, [[u8; 8]; 4]>(NO_KEY);
    KlendInstruction::new(
        bytemuck::must_cast([INIT_USER_METADATA, first, second, third, fourth]),
        [
            AccountMeta::readonly_signer(keys.owner),
            AccountMeta::writable_signer(keys.fee_payer),
            AccountMeta::writable(keys.user_metadata),
            ABSENT,
            AccountMeta::readonly(&SYSVAR_RENT_ID),
            AccountMeta::readonly(&SYSTEM_PROGRAM_ID),
        ],
    )
}

/// The accounts of `init_obligation`.
#[derive(Clone, Copy, Debug)]
pub struct InitObligationKeys<'a> {
    /// The obligation's owner: the PDA, signing.
    pub owner: &'a Pubkey,
    /// Pays the rent: signing, writable.
    pub fee_payer: &'a Pubkey,
    /// The obligation klend creates: its PDA of `[tag, id, owner, market, 0, 0]`.
    pub obligation: &'a Pubkey,
    /// The market the obligation is in.
    pub lending_market: &'a Pubkey,
    /// The owner's user metadata.
    pub owner_user_metadata: &'a Pubkey,
}

/// `init_obligation`: creates the owner's default obligation in the market ([`OBLIGATION_TAG`],
/// [`OBLIGATION_ID`]), whose seed accounts are both the all-zero key.
#[must_use]
pub fn init_obligation<'a>(keys: &InitObligationKeys<'a>) -> KlendInstruction<'a, 9, 10> {
    KlendInstruction::new(
        with_bytes(INIT_OBLIGATION, &[OBLIGATION_TAG, OBLIGATION_ID]),
        [
            AccountMeta::readonly_signer(keys.owner),
            AccountMeta::writable_signer(keys.fee_payer),
            AccountMeta::writable(keys.obligation),
            AccountMeta::readonly(keys.lending_market),
            AccountMeta::readonly(&NO_KEY),
            AccountMeta::readonly(&NO_KEY),
            AccountMeta::readonly(keys.owner_user_metadata),
            AccountMeta::readonly(&SYSVAR_RENT_ID),
            AccountMeta::readonly(&SYSTEM_PROGRAM_ID),
        ],
    )
}

/// The accounts of `init_obligation_farms_for_reserve`.
#[derive(Clone, Copy, Debug)]
pub struct InitObligationFarmKeys<'a> {
    /// Pays the rent: signing, writable.
    pub payer: &'a Pubkey,
    /// The obligation's owner, which does not sign.
    pub owner: &'a Pubkey,
    /// The obligation.
    pub obligation: &'a Pubkey,
    /// The market's authority, which klend derives from the market.
    pub lending_market_authority: &'a Pubkey,
    /// The reserve whose farm the obligation joins.
    pub reserve: &'a Pubkey,
    /// The reserve's farm of the kind joined.
    pub reserve_farm_state: &'a Pubkey,
    /// The obligation's account in the farm that Kamino Farms creates: its PDA of
    /// `["user", farm, obligation]`.
    pub obligation_farm: &'a Pubkey,
    /// The market.
    pub lending_market: &'a Pubkey,
}

/// `init_obligation_farms_for_reserve`: creates the obligation's account in the reserve's farm
/// of `kind`. klend requires it before any operation on a reserve with that farm. Anyone may
/// call it: the owner does not sign.
#[must_use]
pub fn init_obligation_farms_for_reserve<'a>(
    keys: &InitObligationFarmKeys<'a>,
    kind: FarmKind,
) -> KlendInstruction<'a, 11, 9> {
    KlendInstruction::new(
        with_bytes(INIT_OBLIGATION_FARMS_FOR_RESERVE, &[kind as u8]),
        [
            AccountMeta::writable_signer(keys.payer),
            AccountMeta::readonly(keys.owner),
            AccountMeta::writable(keys.obligation),
            AccountMeta::readonly(keys.lending_market_authority),
            AccountMeta::writable(keys.reserve),
            AccountMeta::writable(keys.reserve_farm_state),
            AccountMeta::writable(keys.obligation_farm),
            AccountMeta::readonly(keys.lending_market),
            AccountMeta::readonly(&FARMS_PROGRAM_ID),
            AccountMeta::readonly(&SYSVAR_RENT_ID),
            AccountMeta::readonly(&SYSTEM_PROGRAM_ID),
        ],
    )
}

/// The accounts of a deposit (`deposit_reserve_liquidity_and_obligation_collateral_v2`).
#[derive(Clone, Copy, Debug)]
pub struct DepositKeys<'a> {
    /// The obligation's owner: the PDA, signing.
    pub owner: &'a Pubkey,
    /// The obligation.
    pub obligation: &'a Pubkey,
    /// The market.
    pub lending_market: &'a Pubkey,
    /// The market's authority.
    pub lending_market_authority: &'a Pubkey,
    /// The reserve deposited to.
    pub reserve: &'a Pubkey,
    /// The reserve's liquidity mint (JLP).
    pub reserve_liquidity_mint: &'a Pubkey,
    /// The reserve's liquidity vault, which receives the deposit.
    pub reserve_liquidity_supply: &'a Pubkey,
    /// The reserve's collateral mint, which mints the collateral tokens.
    pub reserve_collateral_mint: &'a Pubkey,
    /// The reserve's collateral vault, which keeps the obligation's collateral tokens.
    pub reserve_destination_deposit_collateral: &'a Pubkey,
    /// The owner's token account the deposit comes from.
    pub user_source_liquidity: &'a Pubkey,
    /// The token program of the liquidity mint.
    pub liquidity_token_program: &'a Pubkey,
    /// The obligation's accounts in the reserve's collateral farm, if the reserve has one.
    pub farms: Option<FarmKeys<'a>>,
}

/// `deposit_reserve_liquidity_and_obligation_collateral_v2(liquidity_amount)`: deposits
/// liquidity to the reserve and adds the collateral tokens to the obligation. It needs the
/// reserve and the obligation refreshed in the slot, with no price check.
#[must_use]
pub fn deposit_reserve_liquidity_and_obligation_collateral_v2<'a>(
    keys: &DepositKeys<'a>,
    liquidity_amount: u64,
) -> KlendInstruction<'a, 17, 16> {
    let [farm_user_state, farm_state] = FarmKeys::metas(keys.farms.as_ref());
    KlendInstruction::new(
        with_u64(
            DEPOSIT_RESERVE_LIQUIDITY_AND_OBLIGATION_COLLATERAL_V2,
            liquidity_amount,
        ),
        [
            AccountMeta::writable_signer(keys.owner),
            AccountMeta::writable(keys.obligation),
            AccountMeta::readonly(keys.lending_market),
            AccountMeta::readonly(keys.lending_market_authority),
            AccountMeta::writable(keys.reserve),
            AccountMeta::readonly(keys.reserve_liquidity_mint),
            AccountMeta::writable(keys.reserve_liquidity_supply),
            AccountMeta::writable(keys.reserve_collateral_mint),
            AccountMeta::writable(keys.reserve_destination_deposit_collateral),
            AccountMeta::writable(keys.user_source_liquidity),
            ABSENT,
            AccountMeta::readonly(&TOKEN_PROGRAM_ID),
            AccountMeta::readonly(keys.liquidity_token_program),
            AccountMeta::readonly(&SYSVAR_INSTRUCTIONS_ID),
            farm_user_state,
            farm_state,
            AccountMeta::readonly(&FARMS_PROGRAM_ID),
        ],
    )
}

/// The accounts of a borrow (`borrow_obligation_liquidity_v2`).
#[derive(Clone, Copy, Debug)]
pub struct BorrowKeys<'a> {
    /// The obligation's owner: the PDA, signing.
    pub owner: &'a Pubkey,
    /// The obligation.
    pub obligation: &'a Pubkey,
    /// The market.
    pub lending_market: &'a Pubkey,
    /// The market's authority.
    pub lending_market_authority: &'a Pubkey,
    /// The reserve borrowed from.
    pub borrow_reserve: &'a Pubkey,
    /// The reserve's liquidity mint (USDC).
    pub borrow_reserve_liquidity_mint: &'a Pubkey,
    /// The reserve's liquidity vault, which pays out the borrow.
    pub reserve_source_liquidity: &'a Pubkey,
    /// The reserve's fee vault, which receives the borrow fee.
    pub borrow_reserve_liquidity_fee_receiver: &'a Pubkey,
    /// The owner's token account the borrow goes to.
    pub user_destination_liquidity: &'a Pubkey,
    /// The token program of the liquidity mint.
    pub token_program: &'a Pubkey,
    /// The obligation's accounts in the reserve's debt farm, if the reserve has one.
    pub farms: Option<FarmKeys<'a>>,
}

/// `borrow_obligation_liquidity_v2(liquidity_amount)`, with no referrer: borrows from the
/// reserve to the owner's token account. It needs the reserve and the obligation refreshed in
/// the slot with every price check ([`super::PriceChecks::ALL`]).
///
/// `deposit_reserve` is the reserve of the obligation's deposit, which klend takes after the
/// accounts above, as `klend-interface`'s helpers pass it. klend reads it only for an
/// obligation in an elevation group, which a Ballast obligation never joins.
#[must_use]
pub fn borrow_obligation_liquidity_v2<'a>(
    keys: &BorrowKeys<'a>,
    liquidity_amount: u64,
    deposit_reserve: Option<&'a Pubkey>,
) -> KlendInstruction<'a, 16, 16> {
    let [farm_user_state, farm_state] = FarmKeys::metas(keys.farms.as_ref());
    KlendInstruction::first(
        with_u64(BORROW_OBLIGATION_LIQUIDITY_V2, liquidity_amount),
        [
            AccountMeta::readonly_signer(keys.owner),
            AccountMeta::writable(keys.obligation),
            AccountMeta::readonly(keys.lending_market),
            AccountMeta::readonly(keys.lending_market_authority),
            AccountMeta::writable(keys.borrow_reserve),
            AccountMeta::readonly(keys.borrow_reserve_liquidity_mint),
            AccountMeta::writable(keys.reserve_source_liquidity),
            AccountMeta::writable(keys.borrow_reserve_liquidity_fee_receiver),
            AccountMeta::writable(keys.user_destination_liquidity),
            ABSENT,
            AccountMeta::readonly(keys.token_program),
            AccountMeta::readonly(&SYSVAR_INSTRUCTIONS_ID),
            farm_user_state,
            farm_state,
            AccountMeta::readonly(&FARMS_PROGRAM_ID),
            deposit_reserve.map_or(ABSENT, AccountMeta::writable),
        ],
        if deposit_reserve.is_some() { 16 } else { 15 },
    )
}

/// The accounts of a repayment (`repay_obligation_liquidity_v2`).
#[derive(Clone, Copy, Debug)]
pub struct RepayKeys<'a> {
    /// The obligation's owner: the PDA, signing.
    pub owner: &'a Pubkey,
    /// The obligation.
    pub obligation: &'a Pubkey,
    /// The market.
    pub lending_market: &'a Pubkey,
    /// The reserve repaid to.
    pub repay_reserve: &'a Pubkey,
    /// The reserve's liquidity mint (USDC).
    pub reserve_liquidity_mint: &'a Pubkey,
    /// The reserve's liquidity vault, which receives the repayment.
    pub reserve_destination_liquidity: &'a Pubkey,
    /// The owner's token account the repayment comes from.
    pub user_source_liquidity: &'a Pubkey,
    /// The token program of the liquidity mint.
    pub token_program: &'a Pubkey,
    /// The obligation's accounts in the reserve's debt farm, if the reserve has one.
    pub farms: Option<FarmKeys<'a>>,
    /// The market's authority.
    pub lending_market_authority: &'a Pubkey,
}

/// `repay_obligation_liquidity_v2(liquidity_amount)`: repays the obligation's debt in the
/// reserve from the owner's token account; `u64::MAX` repays all of it. It needs the reserve
/// and the obligation refreshed in the slot, with no price check.
///
/// `deposit_reserve` is as for [`borrow_obligation_liquidity_v2`].
#[must_use]
pub fn repay_obligation_liquidity_v2<'a>(
    keys: &RepayKeys<'a>,
    liquidity_amount: u64,
    deposit_reserve: Option<&'a Pubkey>,
) -> KlendInstruction<'a, 14, 16> {
    let [farm_user_state, farm_state] = FarmKeys::metas(keys.farms.as_ref());
    KlendInstruction::first(
        with_u64(REPAY_OBLIGATION_LIQUIDITY_V2, liquidity_amount),
        [
            AccountMeta::readonly_signer(keys.owner),
            AccountMeta::writable(keys.obligation),
            AccountMeta::readonly(keys.lending_market),
            AccountMeta::writable(keys.repay_reserve),
            AccountMeta::readonly(keys.reserve_liquidity_mint),
            AccountMeta::writable(keys.reserve_destination_liquidity),
            AccountMeta::writable(keys.user_source_liquidity),
            AccountMeta::readonly(keys.token_program),
            AccountMeta::readonly(&SYSVAR_INSTRUCTIONS_ID),
            farm_user_state,
            farm_state,
            AccountMeta::readonly(keys.lending_market_authority),
            AccountMeta::readonly(&FARMS_PROGRAM_ID),
            deposit_reserve.map_or(ABSENT, AccountMeta::writable),
        ],
        if deposit_reserve.is_some() { 14 } else { 13 },
    )
}

/// The accounts of a withdrawal
/// (`withdraw_obligation_collateral_and_redeem_reserve_collateral_v2`).
#[derive(Clone, Copy, Debug)]
pub struct WithdrawKeys<'a> {
    /// The obligation's owner: the PDA, signing. klend closes the obligation to it when the
    /// withdrawal leaves no position.
    pub owner: &'a Pubkey,
    /// The obligation.
    pub obligation: &'a Pubkey,
    /// The market.
    pub lending_market: &'a Pubkey,
    /// The market's authority.
    pub lending_market_authority: &'a Pubkey,
    /// The reserve withdrawn from.
    pub withdraw_reserve: &'a Pubkey,
    /// The reserve's liquidity mint (JLP).
    pub reserve_liquidity_mint: &'a Pubkey,
    /// The reserve's collateral vault, which gives up the collateral tokens.
    pub reserve_source_collateral: &'a Pubkey,
    /// The reserve's collateral mint, which burns them.
    pub reserve_collateral_mint: &'a Pubkey,
    /// The reserve's liquidity vault, which pays out the liquidity.
    pub reserve_liquidity_supply: &'a Pubkey,
    /// The owner's token account the liquidity goes to.
    pub user_destination_liquidity: &'a Pubkey,
    /// The token program of the liquidity mint.
    pub liquidity_token_program: &'a Pubkey,
    /// The obligation's accounts in the reserve's collateral farm, if the reserve has one.
    pub farms: Option<FarmKeys<'a>>,
}

/// `withdraw_obligation_collateral_and_redeem_reserve_collateral_v2(collateral_amount)`:
/// takes collateral tokens out of the obligation and redeems them for liquidity in the
/// owner's token account; `u64::MAX` withdraws all of it. It needs the reserve and the
/// obligation refreshed in the slot: with every price check while the obligation has debt,
/// with none otherwise. klend takes no further account.
#[must_use]
pub fn withdraw_obligation_collateral_and_redeem_reserve_collateral_v2<'a>(
    keys: &WithdrawKeys<'a>,
    collateral_amount: u64,
) -> KlendInstruction<'a, 17, 16> {
    let [farm_user_state, farm_state] = FarmKeys::metas(keys.farms.as_ref());
    KlendInstruction::new(
        with_u64(
            WITHDRAW_OBLIGATION_COLLATERAL_AND_REDEEM_RESERVE_COLLATERAL_V2,
            collateral_amount,
        ),
        [
            AccountMeta::writable_signer(keys.owner),
            AccountMeta::writable(keys.obligation),
            AccountMeta::readonly(keys.lending_market),
            AccountMeta::readonly(keys.lending_market_authority),
            AccountMeta::writable(keys.withdraw_reserve),
            AccountMeta::readonly(keys.reserve_liquidity_mint),
            AccountMeta::writable(keys.reserve_source_collateral),
            AccountMeta::writable(keys.reserve_collateral_mint),
            AccountMeta::writable(keys.reserve_liquidity_supply),
            AccountMeta::writable(keys.user_destination_liquidity),
            ABSENT,
            AccountMeta::readonly(&TOKEN_PROGRAM_ID),
            AccountMeta::readonly(keys.liquidity_token_program),
            AccountMeta::readonly(&SYSVAR_INSTRUCTIONS_ID),
            farm_user_state,
            farm_state,
            AccountMeta::readonly(&FARMS_PROGRAM_ID),
        ],
    )
}

#[cfg(test)]
pub(super) mod tests {
    use bytemuck::Pod;
    use klend_interface::instructions as klend;
    use klend_interface::types::InitObligationArgs;
    use klend_interface::util::writable;

    use super::*;

    /// A key of its own for each number.
    const fn key(n: u8) -> Pubkey {
        [n; 32]
    }

    /// `key` in `klend-interface`'s key type.
    fn their<T: Pod>(key: Pubkey) -> T {
        bytemuck::cast(key)
    }

    /// An instruction as plain values: the program, the data, and each account with its
    /// writable and signer flags.
    pub(in crate::venues::kamino) type Parts = (Pubkey, Vec<u8>, Vec<(Pubkey, bool, bool)>);

    /// The parts of one of our instructions.
    pub(in crate::venues::kamino) fn ours<const ACCOUNTS: usize, const DATA: usize>(
        instruction: &KlendInstruction<'_, ACCOUNTS, DATA>,
    ) -> Parts {
        let instruction = instruction.instruction();
        (
            *instruction.program_id,
            instruction.data.to_vec(),
            instruction
                .accounts
                .iter()
                .map(|meta| (*meta.pubkey, meta.is_writable, meta.is_signer))
                .collect(),
        )
    }

    /// The parts of an instruction `klend-interface` built.
    macro_rules! theirs {
        ($instruction:expr) => {{
            let instruction = $instruction;
            let parts: $crate::venues::kamino::encode::tests::Parts = (
                instruction.program_id.to_bytes(),
                instruction.data.clone(),
                instruction
                    .accounts
                    .iter()
                    .map(|meta| (meta.pubkey.to_bytes(), meta.is_writable, meta.is_signer))
                    .collect(),
            );
            parts
        }};
    }
    pub(in crate::venues::kamino) use theirs;

    /// Amounts at the edges of the argument and in between.
    const AMOUNTS: [u64; 4] = [0, 1, 1_234_567_890, u64::MAX];

    /// The deposit reserve passed after a borrow's or a repayment's accounts, with each amount.
    fn amounts_and_deposit_reserves(reserve: &Pubkey) -> [(u64, Option<&Pubkey>); 8] {
        let mut cases = [(0, None); 8];
        for (case, (amount, deposit)) in cases.iter_mut().zip(
            AMOUNTS
                .into_iter()
                .flat_map(|amount| [(amount, Some(reserve)), (amount, None)]),
        ) {
            *case = (amount, deposit);
        }
        cases
    }

    const FARM_USER_STATE: Pubkey = key(30);
    const FARM_STATE: Pubkey = key(31);

    /// An operation with farm accounts and without.
    const FARM_CASES: [Option<FarmKeys<'static>>; 2] = [
        Some(FarmKeys {
            obligation_farm_user_state: &FARM_USER_STATE,
            reserve_farm_state: &FARM_STATE,
        }),
        None,
    ];

    /// The farm accounts as `klend-interface` takes them.
    fn their_farms<T: Pod>(farms: Option<FarmKeys<'_>>) -> (Option<T>, Option<T>) {
        (
            farms.map(|farms| their(*farms.obligation_farm_user_state)),
            farms.map(|farms| their(*farms.reserve_farm_state)),
        )
    }

    #[test]
    fn discriminators_are_klend_interfaces() {
        use klend_interface::discriminators as theirs;

        let pairs = [
            (discriminator::REFRESH_RESERVE, theirs::REFRESH_RESERVE),
            (
                discriminator::REFRESH_OBLIGATION,
                theirs::REFRESH_OBLIGATION,
            ),
            (
                discriminator::REFRESH_RESERVES_BATCH,
                theirs::REFRESH_RESERVES_BATCH,
            ),
            (
                discriminator::INIT_USER_METADATA,
                theirs::INIT_USER_METADATA,
            ),
            (discriminator::INIT_OBLIGATION, theirs::INIT_OBLIGATION),
            (
                discriminator::INIT_OBLIGATION_FARMS_FOR_RESERVE,
                theirs::INIT_OBLIGATION_FARMS_FOR_RESERVE,
            ),
            (
                discriminator::DEPOSIT_RESERVE_LIQUIDITY_AND_OBLIGATION_COLLATERAL_V2,
                theirs::DEPOSIT_RESERVE_LIQUIDITY_AND_OBLIGATION_COLLATERAL_V2,
            ),
            (
                discriminator::BORROW_OBLIGATION_LIQUIDITY_V2,
                theirs::BORROW_OBLIGATION_LIQUIDITY_V2,
            ),
            (
                discriminator::REPAY_OBLIGATION_LIQUIDITY_V2,
                theirs::REPAY_OBLIGATION_LIQUIDITY_V2,
            ),
            (
                discriminator::WITHDRAW_OBLIGATION_COLLATERAL_AND_REDEEM_RESERVE_COLLATERAL_V2,
                theirs::WITHDRAW_OBLIGATION_COLLATERAL_AND_REDEEM_RESERVE_COLLATERAL_V2,
            ),
        ];
        for (ours, theirs) in pairs {
            assert_eq!(ours, theirs);
        }
    }

    #[test]
    fn refresh_reserve_is_klend_interfaces() {
        let oracles = [key(3), key(4), key(5), key(6)];
        // Each oracle present or absent: all sixteen combinations.
        for mask in 0..16 {
            let oracle = |n: usize| (mask & (1 << n) != 0).then(|| &oracles[n]);
            let keys = RefreshReserveKeys {
                reserve: &key(1),
                lending_market: &key(2),
                pyth_oracle: oracle(0),
                switchboard_price_oracle: oracle(1),
                switchboard_twap_oracle: oracle(2),
                scope_prices: oracle(3),
            };
            let expected = theirs!(klend::refresh_reserve(klend::RefreshReserveAccounts {
                reserve: their(key(1)),
                lending_market: their(key(2)),
                pyth_oracle: oracle(0).map(|key| their(*key)),
                switchboard_price_oracle: oracle(1).map(|key| their(*key)),
                switchboard_twap_oracle: oracle(2).map(|key| their(*key)),
                scope_prices: oracle(3).map(|key| their(*key)),
            }));
            assert_eq!(
                ours(&refresh_reserve(&keys)),
                expected,
                "oracles {mask:04b}"
            );
        }
    }

    #[test]
    fn refresh_obligation_is_klend_interfaces() {
        let (market, obligation, deposit, borrow) = (key(1), key(2), key(3), key(4));
        for (deposit_reserve, borrow_reserve) in [
            (Some(&deposit), Some(&borrow)),
            (Some(&deposit), None),
            (None, Some(&borrow)),
            (None, None),
        ] {
            let remaining = deposit_reserve
                .into_iter()
                .chain(borrow_reserve)
                .map(|reserve| writable(their(*reserve)))
                .collect();
            let expected = theirs!(klend::refresh_obligation(
                klend::RefreshObligationAccounts {
                    lending_market: their(market),
                    obligation: their(obligation),
                },
                remaining,
            ));
            let instruction =
                refresh_obligation(&market, &obligation, deposit_reserve, borrow_reserve);
            assert_eq!(
                ours(&instruction),
                expected,
                "{deposit_reserve:?} {borrow_reserve:?}"
            );
        }
    }

    #[test]
    fn init_user_metadata_is_klend_interfaces() {
        let keys = InitUserMetadataKeys {
            owner: &key(1),
            fee_payer: &key(2),
            user_metadata: &key(3),
        };
        let expected = theirs!(klend::init_user_metadata(
            klend::InitUserMetadataAccounts {
                owner: their(key(1)),
                fee_payer: their(key(2)),
                user_metadata: their(key(3)),
                referrer_user_metadata: None,
            },
            their(NO_KEY),
        ));
        assert_eq!(ours(&init_user_metadata(&keys)), expected);
    }

    #[test]
    fn init_obligation_is_klend_interfaces() {
        let keys = InitObligationKeys {
            owner: &key(1),
            fee_payer: &key(2),
            obligation: &key(3),
            lending_market: &key(4),
            owner_user_metadata: &key(5),
        };
        let expected = theirs!(klend::init_obligation(
            klend::InitObligationAccounts {
                obligation_owner: their(key(1)),
                fee_payer: their(key(2)),
                obligation: their(key(3)),
                lending_market: their(key(4)),
                seed1_account: their(NO_KEY),
                seed2_account: their(NO_KEY),
                owner_user_metadata: their(key(5)),
            },
            InitObligationArgs {
                tag: OBLIGATION_TAG,
                id: OBLIGATION_ID,
            },
        ));
        assert_eq!(ours(&init_obligation(&keys)), expected);
        assert_eq!((OBLIGATION_TAG, OBLIGATION_ID), (0, 0));
    }

    #[test]
    fn init_obligation_farms_for_reserve_is_klend_interfaces() {
        let keys = InitObligationFarmKeys {
            payer: &key(1),
            owner: &key(2),
            obligation: &key(3),
            lending_market_authority: &key(4),
            reserve: &key(5),
            reserve_farm_state: &key(6),
            obligation_farm: &key(7),
            lending_market: &key(8),
        };
        for kind in [FarmKind::Collateral, FarmKind::Debt] {
            let expected = theirs!(klend::init_obligation_farms_for_reserve(
                klend::InitObligationFarmsForReserveAccounts {
                    payer: their(key(1)),
                    owner: their(key(2)),
                    obligation: their(key(3)),
                    lending_market_authority: their(key(4)),
                    reserve: their(key(5)),
                    reserve_farm_state: their(key(6)),
                    obligation_farm: their(key(7)),
                    lending_market: their(key(8)),
                },
                kind as u8,
            ));
            assert_eq!(
                ours(&init_obligation_farms_for_reserve(&keys, kind)),
                expected,
                "{kind:?}"
            );
        }
    }

    #[test]
    fn deposit_is_klend_interfaces() {
        for farms in FARM_CASES {
            let keys = DepositKeys {
                owner: &key(1),
                obligation: &key(2),
                lending_market: &key(3),
                lending_market_authority: &key(4),
                reserve: &key(5),
                reserve_liquidity_mint: &key(6),
                reserve_liquidity_supply: &key(7),
                reserve_collateral_mint: &key(8),
                reserve_destination_deposit_collateral: &key(9),
                user_source_liquidity: &key(10),
                liquidity_token_program: &TOKEN_PROGRAM_ID,
                farms,
            };
            let (obligation_farm_user_state, reserve_farm_state) = their_farms(farms);
            for amount in AMOUNTS {
                let expected = theirs!(
                    klend::deposit_reserve_liquidity_and_obligation_collateral_v2(
                        klend::DepositReserveLiquidityAndObligationCollateralV2Accounts {
                            owner: their(key(1)),
                            obligation: their(key(2)),
                            lending_market: their(key(3)),
                            lending_market_authority: their(key(4)),
                            reserve: their(key(5)),
                            reserve_liquidity_mint: their(key(6)),
                            reserve_liquidity_supply: their(key(7)),
                            reserve_collateral_mint: their(key(8)),
                            reserve_destination_deposit_collateral: their(key(9)),
                            user_source_liquidity: their(key(10)),
                            placeholder_user_destination_collateral: None,
                            liquidity_token_program: their(TOKEN_PROGRAM_ID),
                            obligation_farm_user_state,
                            reserve_farm_state,
                        },
                        amount,
                    )
                );
                let instruction =
                    deposit_reserve_liquidity_and_obligation_collateral_v2(&keys, amount);
                assert_eq!(ours(&instruction), expected, "{farms:?} {amount}");
            }
        }
    }

    #[test]
    fn borrow_is_klend_interfaces() {
        let deposit_reserve = key(20);
        for farms in FARM_CASES {
            let keys = BorrowKeys {
                owner: &key(1),
                obligation: &key(2),
                lending_market: &key(3),
                lending_market_authority: &key(4),
                borrow_reserve: &key(5),
                borrow_reserve_liquidity_mint: &key(6),
                reserve_source_liquidity: &key(7),
                borrow_reserve_liquidity_fee_receiver: &key(8),
                user_destination_liquidity: &key(9),
                token_program: &TOKEN_PROGRAM_ID,
                farms,
            };
            let (obligation_farm_user_state, reserve_farm_state) = their_farms(farms);
            for (amount, deposit) in amounts_and_deposit_reserves(&deposit_reserve) {
                let remaining = deposit
                    .map(|reserve| writable(their(*reserve)))
                    .into_iter()
                    .collect();
                let expected = theirs!(klend::borrow_obligation_liquidity_v2(
                    klend::BorrowObligationLiquidityV2Accounts {
                        owner: their(key(1)),
                        obligation: their(key(2)),
                        lending_market: their(key(3)),
                        lending_market_authority: their(key(4)),
                        borrow_reserve: their(key(5)),
                        borrow_reserve_liquidity_mint: their(key(6)),
                        reserve_source_liquidity: their(key(7)),
                        borrow_reserve_liquidity_fee_receiver: their(key(8)),
                        user_destination_liquidity: their(key(9)),
                        referrer_token_state: None,
                        token_program: their(TOKEN_PROGRAM_ID),
                        obligation_farm_user_state,
                        reserve_farm_state,
                    },
                    amount,
                    remaining,
                ));
                let instruction = borrow_obligation_liquidity_v2(&keys, amount, deposit);
                assert_eq!(
                    ours(&instruction),
                    expected,
                    "{farms:?} {amount} {deposit:?}"
                );
            }
        }
    }

    #[test]
    fn repay_is_klend_interfaces() {
        let deposit_reserve = key(20);
        for farms in FARM_CASES {
            let keys = RepayKeys {
                owner: &key(1),
                obligation: &key(2),
                lending_market: &key(3),
                repay_reserve: &key(5),
                reserve_liquidity_mint: &key(6),
                reserve_destination_liquidity: &key(7),
                user_source_liquidity: &key(9),
                token_program: &TOKEN_PROGRAM_ID,
                farms,
                lending_market_authority: &key(4),
            };
            let (obligation_farm_user_state, reserve_farm_state) = their_farms(farms);
            for (amount, deposit) in amounts_and_deposit_reserves(&deposit_reserve) {
                let remaining = deposit
                    .map(|reserve| writable(their(*reserve)))
                    .into_iter()
                    .collect();
                let expected = theirs!(klend::repay_obligation_liquidity_v2(
                    klend::RepayObligationLiquidityV2Accounts {
                        owner: their(key(1)),
                        obligation: their(key(2)),
                        lending_market: their(key(3)),
                        repay_reserve: their(key(5)),
                        reserve_liquidity_mint: their(key(6)),
                        reserve_destination_liquidity: their(key(7)),
                        user_source_liquidity: their(key(9)),
                        token_program: their(TOKEN_PROGRAM_ID),
                        obligation_farm_user_state,
                        reserve_farm_state,
                        lending_market_authority: their(key(4)),
                    },
                    amount,
                    remaining,
                ));
                let instruction = repay_obligation_liquidity_v2(&keys, amount, deposit);
                assert_eq!(
                    ours(&instruction),
                    expected,
                    "{farms:?} {amount} {deposit:?}"
                );
            }
        }
    }

    #[test]
    fn withdraw_is_klend_interfaces() {
        for farms in FARM_CASES {
            let keys = WithdrawKeys {
                owner: &key(1),
                obligation: &key(2),
                lending_market: &key(3),
                lending_market_authority: &key(4),
                withdraw_reserve: &key(5),
                reserve_liquidity_mint: &key(6),
                reserve_source_collateral: &key(7),
                reserve_collateral_mint: &key(8),
                reserve_liquidity_supply: &key(9),
                user_destination_liquidity: &key(10),
                liquidity_token_program: &TOKEN_PROGRAM_ID,
                farms,
            };
            let (obligation_farm_user_state, reserve_farm_state) = their_farms(farms);
            for amount in AMOUNTS {
                let expected = theirs!(
                    klend::withdraw_obligation_collateral_and_redeem_reserve_collateral_v2(
                        klend::WithdrawObligationCollateralAndRedeemReserveCollateralV2Accounts {
                            owner: their(key(1)),
                            obligation: their(key(2)),
                            lending_market: their(key(3)),
                            lending_market_authority: their(key(4)),
                            withdraw_reserve: their(key(5)),
                            reserve_liquidity_mint: their(key(6)),
                            reserve_source_collateral: their(key(7)),
                            reserve_collateral_mint: their(key(8)),
                            reserve_liquidity_supply: their(key(9)),
                            user_destination_liquidity: their(key(10)),
                            placeholder_user_destination_collateral: None,
                            liquidity_token_program: their(TOKEN_PROGRAM_ID),
                            obligation_farm_user_state,
                            reserve_farm_state,
                        },
                        amount,
                    )
                );
                let instruction =
                    withdraw_obligation_collateral_and_redeem_reserve_collateral_v2(&keys, amount);
                assert_eq!(ours(&instruction), expected, "{farms:?} {amount}");
            }
        }
    }

    #[test]
    fn an_instruction_takes_only_the_accounts_in_use() {
        let (market, obligation) = (key(1), key(2));
        let instruction = refresh_obligation(&market, &obligation, None, None);
        assert_eq!(instruction.accounts().len(), 2);
        assert_eq!(instruction.instruction().accounts.len(), 2);
        assert_eq!(instruction.data(), &discriminator::REFRESH_OBLIGATION);
        let borrow = BorrowKeys {
            owner: &key(1),
            obligation: &key(2),
            lending_market: &key(3),
            lending_market_authority: &key(4),
            borrow_reserve: &key(5),
            borrow_reserve_liquidity_mint: &key(6),
            reserve_source_liquidity: &key(7),
            borrow_reserve_liquidity_fee_receiver: &key(8),
            user_destination_liquidity: &key(9),
            token_program: &TOKEN_PROGRAM_ID,
            farms: None,
        };
        assert_eq!(
            borrow_obligation_liquidity_v2(&borrow, 1, None)
                .accounts()
                .len(),
            15
        );
    }
}
