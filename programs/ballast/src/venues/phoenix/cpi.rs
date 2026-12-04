//! The adapter's calls to Phoenix, Ember and Hawkeye.
//!
//! Each operation takes accounts checked by [`super::accounts`] and buffers to encode the call
//! in, and sends one instruction; reading the trader's health sends one view of each pinned
//! market besides. `phoenix-rise-ix` encodes the instructions it has a CPI wrapper for. The
//! three it has none for, `ConsumeWithdrawQueue` and Hawkeye's `ViewMarginForAsset` and
//! `ViewBbo`, are encoded here, as `phoenix-rise-ix`'s off-chain builders encode them.
//!
//! Where Phoenix asks the trader wallet to sign, the Ballast account signs with its seeds.
//! Off-chain, Pinocchio checks a CPI's accounts and sends nothing: the host tests read the
//! instruction back from the buffers, and the fork tests send what the same code encodes.

use core::slice;

use ballast_math::TradingHealth;
use phoenix_rise_ix::cpi::{CpiBuffers, CpiScratch, ember, hawkeye, phoenix};
use phoenix_rise_ix::types::{OrderFlags, SelfTradeBehavior, Side};
use phoenix_rise_ix::{HawkeyeInstruction, PhoenixInstruction};
use pinocchio::ProgramResult;
use pinocchio::account_info::AccountInfo;
use pinocchio::cpi::slice_invoke;
use pinocchio::instruction::{AccountMeta, Instruction, Signer};
use pinocchio::program_error::ProgramError;
use pinocchio::pubkey::Pubkey;

use super::accounts::{Crank, Deposit, Ember, Market, Register, Views, Wallet, Withdraw};
use super::address::{MAX_POSITIONS, TRADER_PDA_INDEX, TRADER_SUBACCOUNT};
use super::config::MAX_MARKETS;
use super::error::PhoenixError;
use super::margin::{self, AssetMargin, Margin, Prices};
use crate::env::Env;
use crate::token;

/// Accounts of the largest call: `WithdrawFunds` and `ConsumeWithdrawQueue` name twelve.
pub const MAX_ACCOUNTS: usize = 12;
/// Bytes of the longest instruction data: a market order's.
pub const MAX_DATA_LEN: usize = phoenix::PLACE_MARKET_ORDER_MAX_DATA_LEN;
/// Buffers for any call of this module, on the stack.
pub type Scratch<'a> = CpiScratch<'a, MAX_ACCOUNTS, MAX_DATA_LEN>;

// Every call fits the scratch. With one trader index and one active trader buffer account,
// a withdrawal names twelve accounts, an order or a cancellation ten, a registration seven
// and Ember eight; the crank (twelve), the asset view (six) and the prices view (seven) are
// encoded here.
const _: () = {
    assert!(phoenix::PHOENIX_WITHDRAW_MIN_ACCOUNT_COUNT + 2 == MAX_ACCOUNTS);
    assert!(phoenix::PLACE_MARKET_ORDER_MIN_ACCOUNT_COUNT + 2 <= MAX_ACCOUNTS);
    assert!(phoenix::PHOENIX_DEPOSIT_MIN_ACCOUNT_COUNT + 2 <= MAX_ACCOUNTS);
    assert!(phoenix::REGISTER_TRADER_ACCOUNT_COUNT <= MAX_ACCOUNTS);
    assert!(ember::EMBER_DEPOSIT_ACCOUNT_COUNT <= MAX_ACCOUNTS);
    assert!(ember::EMBER_WITHDRAW_ACCOUNT_COUNT <= MAX_ACCOUNTS);
    assert!(phoenix::REGISTER_TRADER_DATA_LEN <= MAX_DATA_LEN);
    assert!(ember::EMBER_WITHDRAW_MAX_DATA_LEN <= MAX_DATA_LEN);
};

/// What a withdrawal did, read from the Ballast account's balance of Phoenix's collateral
/// token before and after the call.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Withdrawal {
    /// Phoenix paid this many base units into the Ballast account's token account.
    Paid(u64),
    /// Phoenix paid nothing: the request waits in the withdraw queue, and the crank
    /// ([`consume_withdraw_queue`]) pays it later. A new withdrawal would replace it.
    Queued,
}

impl Withdrawal {
    /// What a call did to the balance: nothing, or a payment.
    ///
    /// # Errors
    /// [`PhoenixError::UnexpectedWithdrawal`] if the balance fell.
    pub fn from_balances(before: u64, after: u64) -> Result<Self, PhoenixError> {
        match after.checked_sub(before) {
            None => Err(PhoenixError::UnexpectedWithdrawal),
            Some(0) => Ok(Self::Queued),
            Some(paid) => Ok(Self::Paid(paid)),
        }
    }
}

/// Registers the Ballast account's trader account: PDA index 0, subaccount 0, room for
/// [`MAX_POSITIONS`] positions. The owner pays the rent. Phoenix asks no signature of the
/// trader wallet here, so the Ballast account does not sign.
///
/// # Errors
/// Phoenix's error if it refuses, for instance because the account exists.
pub fn register<'a>(accounts: &Register<'a>, buffers: &mut CpiBuffers<'a, '_>) -> ProgramResult {
    phoenix::RegisterTrader {
        phoenix_program: accounts.eternal,
        log_authority: accounts.log_authority,
        global_config: accounts.global_config,
        payer: accounts.payer,
        trader: accounts.wallet.info(),
        trader_account: accounts.trader_account,
        system_program: accounts.system_program,
    }
    .invoke_with_buffers(
        phoenix::RegisterTraderArgs::new(MAX_POSITIONS, TRADER_PDA_INDEX, TRADER_SUBACCOUNT),
        buffers,
    )
}

/// Wraps `amount` base units of the Ballast account's USDC into Phoenix's collateral token,
/// one for one (Ember's `Deposit`).
///
/// # Errors
/// [`PhoenixError::ZeroAmount`], or Ember's error if it refuses.
pub fn wrap_usdc<'a>(
    accounts: &Ember<'a>,
    amount: u64,
    buffers: &mut CpiBuffers<'a, '_>,
) -> ProgramResult {
    let amount = nonzero(amount)?;
    signed(&accounts.wallet, |signers| {
        ember::EmberDeposit {
            ember_program: accounts.program,
            trader: accounts.wallet.info(),
            ember_state: accounts.state,
            usdc_mint: accounts.usdc_mint,
            canonical_mint: accounts.phoenix_usdc_mint,
            trader_usdc_account: accounts.usdc_account,
            trader_phoenix_account: accounts.phoenix_usdc_account,
            ember_vault: accounts.vault,
            token_program: accounts.token_program,
        }
        .invoke_signed_with_buffers(ember::EmberDepositArgs { amount }, signers, buffers)
    })
}

/// Unwraps `amount` base units of the Ballast account's Phoenix collateral token into USDC,
/// one for one (Ember's `Withdraw`).
///
/// # Errors
/// [`PhoenixError::ZeroAmount`], or Ember's error if it refuses.
pub fn unwrap_usdc<'a>(
    accounts: &Ember<'a>,
    amount: u64,
    buffers: &mut CpiBuffers<'a, '_>,
) -> ProgramResult {
    let amount = nonzero(amount)?;
    signed(&accounts.wallet, |signers| {
        ember::EmberWithdraw {
            ember_program: accounts.program,
            trader: accounts.wallet.info(),
            ember_state: accounts.state,
            usdc_mint: accounts.usdc_mint,
            canonical_mint: accounts.phoenix_usdc_mint,
            trader_usdc_account: accounts.usdc_account,
            trader_phoenix_account: accounts.phoenix_usdc_account,
            ember_vault: accounts.vault,
            token_program: accounts.token_program,
        }
        .invoke_signed_with_buffers(
            ember::EmberWithdrawArgs {
                amount: Some(amount),
            },
            signers,
            buffers,
        )
    })
}

/// Deposits `amount` base units of Phoenix's collateral token from the Ballast account into
/// its trader account (`DepositFunds`). Wrap USDC first with [`wrap_usdc`].
///
/// # Errors
/// [`PhoenixError::ZeroAmount`], or Phoenix's error if it refuses.
pub fn deposit<'a>(
    accounts: &Deposit<'a>,
    amount: u64,
    buffers: &mut CpiBuffers<'a, '_>,
) -> ProgramResult {
    let amount = nonzero(amount)?;
    let wallet = accounts.trader.wallet();
    signed(wallet, |signers| {
        phoenix::PhoenixDeposit {
            phoenix_program: accounts.eternal,
            log_authority: accounts.log_authority,
            global_config: accounts.global_config,
            trader: wallet.info(),
            trader_token_account: accounts.phoenix_usdc_account,
            trader_account: accounts.trader.account(),
            global_vault: accounts.global_vault,
            token_program: accounts.token_program,
            global_trader_index: slice::from_ref(accounts.global_trader_index),
            active_trader_buffer: slice::from_ref(accounts.active_trader_buffer),
            permission_account: None,
        }
        .invoke_signed_with_buffers(
            phoenix::PhoenixDepositArgs { amount },
            signers,
            buffers,
        )
    })
}

/// Withdraws `amount` base units of Phoenix's collateral token from the trader account to
/// the Ballast account (`WithdrawFunds`). Phoenix pays at once when its withdrawal budget
/// covers the amount and nothing is queued; otherwise it queues the request and pays
/// nothing.
///
/// # Errors
/// - [`PhoenixError::ZeroAmount`];
/// - [`PhoenixError::UnexpectedWithdrawal`] if the balance fell or grew by more than
///   `amount`;
/// - Phoenix's error if it refuses. It refuses more than the trader may withdraw now
///   ([`Margin::withdrawable`]) at once, whatever its budget: such a request is not queued
///   (checked on the fork).
pub fn withdraw<'a>(
    accounts: &Withdraw<'a>,
    amount: u64,
    buffers: &mut CpiBuffers<'a, '_>,
) -> Result<Withdrawal, ProgramError> {
    let amount = nonzero(amount)?;
    let before = token::balance(accounts.phoenix_usdc_account)?;
    let wallet = accounts.trader.wallet();
    signed(wallet, |signers| {
        phoenix::PhoenixWithdraw {
            phoenix_program: accounts.eternal,
            log_authority: accounts.log_authority,
            global_config: accounts.global_config,
            trader: wallet.info(),
            trader_account: accounts.trader.account(),
            perp_asset_map: accounts.perp_asset_map,
            global_vault: accounts.global_vault,
            trader_token_account: accounts.phoenix_usdc_account,
            token_program: accounts.token_program,
            global_trader_index: slice::from_ref(accounts.global_trader_index),
            active_trader_buffer: slice::from_ref(accounts.active_trader_buffer),
            withdraw_queue: accounts.queue,
        }
        .invoke_signed_with_buffers(
            phoenix::PhoenixWithdrawArgs { amount },
            signers,
            buffers,
        )
    })?;
    let after = token::balance(accounts.phoenix_usdc_account)?;
    match Withdrawal::from_balances(before, after)? {
        Withdrawal::Paid(paid) if paid > amount => Err(PhoenixError::UnexpectedWithdrawal.into()),
        withdrawal => Ok(withdrawal),
    }
}

/// Runs the withdraw queue's crank for the Ballast account's request
/// (`ConsumeWithdrawQueue`). Anyone may run it, and no account signs. Phoenix pays the
/// request once its budget covers it, and pays nothing before.
///
/// # Errors
/// [`PhoenixError::UnexpectedWithdrawal`] if the balance fell, or Phoenix's error if it
/// refuses.
pub fn consume_withdraw_queue<'a>(
    accounts: &Crank<'a>,
    buffers: &mut CpiBuffers<'a, '_>,
) -> Result<Withdrawal, ProgramError> {
    let before = token::balance(accounts.phoenix_usdc_account)?;
    invoke_encoded(
        accounts.eternal.key(),
        [
            (accounts.eternal, false),
            (accounts.log_authority, false),
            (accounts.global_config, true),
            (accounts.perp_asset_map, true),
            (accounts.global_vault, true),
            (accounts.global_trader_index, true),
            (accounts.active_trader_buffer, true),
            (accounts.withdraw_queue, true),
            (accounts.token_program, false),
            (accounts.trader.wallet().info(), false),
            (accounts.phoenix_usdc_account, true),
            (accounts.trader.account(), true),
        ],
        &PhoenixInstruction::ConsumeWithdrawQueue.discriminant(),
        buffers,
    )?;
    let after = token::balance(accounts.phoenix_usdc_account)?;
    Ok(Withdrawal::from_balances(before, after)?)
}

/// Sends a reduce-only market order on the market of `accounts`: up to `base_lots` on
/// `side`, filled at prices no worse than `price_limit` ticks. Phoenix fills what the book
/// and the position allow and cancels the rest; a resting order of the account that the
/// order would match is cancelled.
///
/// The call succeeds when the book fills nothing within the limit: only the position, read
/// again, tells what the order did. Checked on the fork, as are the refusals below.
///
/// # Errors
/// [`PhoenixError::ZeroAmount`] for no lots or a price of zero, or Phoenix's error if it
/// refuses. It refuses an order that would add to the position, or open one where there is
/// none (`OrderReduceOnlyIncreaseExposure`, `0x600c`): send the side
/// [`AssetMargin::reducing_side`] gives, for a market with a position.
pub fn reduce<'a>(
    accounts: &Market<'a>,
    side: Side,
    base_lots: u64,
    price_limit: u64,
    buffers: &mut CpiBuffers<'a, '_>,
) -> ProgramResult {
    let order = reduce_only(side, nonzero(base_lots)?, nonzero(price_limit)?);
    market_order(accounts, order, buffers)
}

/// Sends a market order on the market of `accounts` that may open or add to a position: up
/// to `base_lots` on `side`, filled at prices no worse than `price_limit` ticks. As with
/// [`reduce`], Phoenix fills what the book allows within the limit and cancels the rest, and
/// the call succeeds when nothing fills.
///
/// # Errors
/// [`PhoenixError::ZeroAmount`] for no lots or a price of zero, or Phoenix's error if it
/// refuses, for instance for an order its initial margin does not cover.
pub fn place<'a>(
    accounts: &Market<'a>,
    side: Side,
    base_lots: u64,
    price_limit: u64,
    buffers: &mut CpiBuffers<'a, '_>,
) -> ProgramResult {
    let order = immediate_or_cancel(side, nonzero(base_lots)?, nonzero(price_limit)?);
    market_order(accounts, order, buffers)
}

/// Sends `order` on the market of `accounts`, signed by the Ballast account.
fn market_order<'a>(
    accounts: &Market<'a>,
    order: phoenix::PlaceMarketOrderArgs,
    buffers: &mut CpiBuffers<'a, '_>,
) -> ProgramResult {
    let wallet = accounts.trader.wallet();
    signed(wallet, |signers| {
        phoenix::PlaceMarketOrder {
            phoenix_program: accounts.eternal,
            log_authority: accounts.log_authority,
            global_config: accounts.global_config,
            trader: wallet.info(),
            trader_account: accounts.trader.account(),
            perp_asset_map: accounts.perp_asset_map,
            global_trader_index: slice::from_ref(accounts.global_trader_index),
            active_trader_buffer: slice::from_ref(accounts.active_trader_buffer),
            orderbook: accounts.orderbook,
            spline_collection: accounts.splines,
        }
        .invoke_signed_with_buffers(order, signers, buffers)
    })
}

/// The order [`reduce`] sends: [`immediate_or_cancel`], and reduce-only.
#[must_use]
pub fn reduce_only(side: Side, base_lots: u64, price_limit: u64) -> phoenix::PlaceMarketOrderArgs {
    phoenix::PlaceMarketOrderArgs {
        order_flags: OrderFlags::ReduceOnly,
        ..immediate_or_cancel(side, base_lots, price_limit)
    }
}

/// The order [`place`] sends: immediate or cancel, with a price limit and no minimum fill,
/// so that a thin book fills what it can rather than fail the call. A resting order of the
/// account that it would match is cancelled.
#[must_use]
pub fn immediate_or_cancel(
    side: Side,
    base_lots: u64,
    price_limit: u64,
) -> phoenix::PlaceMarketOrderArgs {
    phoenix::PlaceMarketOrderArgs {
        side,
        price_in_ticks: Some(price_limit),
        num_base_lots: base_lots,
        num_quote_lots: None,
        min_base_lots_to_fill: 0,
        min_quote_lots_to_fill: 0,
        self_trade_behavior: SelfTradeBehavior::CancelProvide,
        match_limit: None,
        client_order_id: 0,
        last_valid_slot: None,
        order_flags: OrderFlags::None,
        cancel_existing: false,
    }
}

/// Cancels every resting order of the trader account on the market of `accounts`
/// (`CancelAll`).
///
/// # Errors
/// Phoenix's error if it refuses.
pub fn cancel_all<'a>(accounts: &Market<'a>, buffers: &mut CpiBuffers<'a, '_>) -> ProgramResult {
    let wallet = accounts.trader.wallet();
    signed(wallet, |signers| {
        phoenix::CancelAll {
            phoenix_program: accounts.eternal,
            log_authority: accounts.log_authority,
            global_config: accounts.global_config,
            trader: wallet.info(),
            trader_account: accounts.trader.account(),
            perp_asset_map: accounts.perp_asset_map,
            global_trader_index: slice::from_ref(accounts.global_trader_index),
            active_trader_buffer: slice::from_ref(accounts.active_trader_buffer),
            orderbook: accounts.orderbook,
            spline_collection: accounts.splines,
        }
        .invoke_signed_with_buffers(phoenix::CancelAllArgs, signers, buffers)
    })
}

/// The trader account's margin (Hawkeye's `ViewMargin`).
///
/// # Errors
/// Hawkeye's error if it refuses, or an error of [`margin::read_margin`].
pub fn view_margin<'a>(
    accounts: &Views<'a>,
    buffers: &mut CpiBuffers<'a, '_>,
    env: &impl Env,
) -> Result<Margin, ProgramError> {
    hawkeye::ViewMargin {
        hawkeye_program: accounts.hawkeye,
        phoenix_program: accounts.eternal,
        global_config: accounts.global_config,
        global_trader_index: slice::from_ref(accounts.global_trader_index),
        active_trader_buffer: slice::from_ref(accounts.active_trader_buffer),
        perp_asset_map: accounts.perp_asset_map,
        trader: accounts.trader.account(),
    }
    .invoke_with_buffers(hawkeye::ViewMarginArgs, buffers)?;
    Ok(margin::read_margin(env)?)
}

/// The trader account's position in `asset_id` (Hawkeye's `ViewMarginForAsset`).
///
/// # Errors
/// Hawkeye's error if it refuses, for instance for an asset it does not list, or an error
/// of [`margin::read_asset`].
pub fn view_asset<'a>(
    accounts: &Views<'a>,
    asset_id: u32,
    buffers: &mut CpiBuffers<'a, '_>,
    env: &impl Env,
) -> Result<AssetMargin, ProgramError> {
    invoke_encoded(
        accounts.hawkeye.key(),
        [
            (accounts.eternal, false),
            (accounts.global_config, false),
            (accounts.global_trader_index, false),
            (accounts.active_trader_buffer, false),
            (accounts.perp_asset_map, false),
            (accounts.trader.account(), false),
        ],
        &view_asset_data(asset_id),
        buffers,
    )?;
    Ok(margin::read_asset(env, asset_id)?)
}

/// `ViewMarginForAsset`'s data: the discriminant, the asset id and four bytes of padding.
#[must_use]
pub fn view_asset_data(asset_id: u32) -> [u8; 16] {
    let [d0, d1, d2, d3, d4, d5, d6, d7] = HawkeyeInstruction::ViewMarginForAsset.discriminant();
    let [a0, a1, a2, a3] = asset_id.to_le_bytes();
    [d0, d1, d2, d3, d4, d5, d6, d7, a0, a1, a2, a3, 0, 0, 0, 0]
}

/// A market's prices (Hawkeye's `ViewBbo`), for the market of `market`, with Hawkeye as
/// `views` checked it. Hawkeye only reads the market's accounts.
///
/// # Errors
/// Hawkeye's error if it refuses, or an error of [`margin::read_prices`].
pub fn view_prices<'a>(
    views: &Views<'a>,
    market: &Market<'a>,
    buffers: &mut CpiBuffers<'a, '_>,
    env: &impl Env,
) -> Result<Prices, ProgramError> {
    invoke_encoded(
        views.hawkeye.key(),
        [
            (market.eternal, false),
            (market.global_config, false),
            (market.global_trader_index, false),
            (market.active_trader_buffer, false),
            (market.perp_asset_map, false),
            (market.orderbook, false),
            (market.splines, false),
        ],
        &HawkeyeInstruction::ViewBbo.discriminant(),
        buffers,
    )?;
    Ok(margin::read_prices(env)?)
}

/// What Hawkeye's views report of the trader account: its margin, and, when it has a
/// position or orders anywhere, its position in each pinned market.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct TraderView {
    /// The trader's margin.
    pub margin: Margin,
    /// Its position in each pinned market, in the configuration's order; `None` for a place
    /// without a market, and for every place when it has no position and no order.
    pub assets: [Option<AssetMargin>; MAX_MARKETS],
}

impl TraderView {
    /// The trader's health, as [`margin::trading_health`] computes it.
    ///
    /// # Errors
    /// An error of [`margin::trading_health`], which refuses a position or orders in a
    /// market the configuration does not pin.
    pub fn health(&self) -> Result<TradingHealth, ProgramError> {
        margin::trading_health(&self.margin, self.assets.iter().flatten())
    }

    /// The trader's position in each pinned market, in base lots, in the configuration's
    /// order: positive long, negative short, zero where the views report none.
    #[must_use]
    pub fn positions(&self) -> [i64; MAX_MARKETS] {
        self.assets
            .map(|asset| asset.map_or(0, |asset| asset.base_lots))
    }
}

/// What Hawkeye's views report of the trader account: one view of the margin, then, when the
/// account has a position or orders, one view of each pinned market.
///
/// # Errors
/// An error of [`view_margin`] or [`view_asset`].
pub fn view_trader<'a>(
    accounts: &Views<'a>,
    buffers: &mut CpiBuffers<'a, '_>,
    env: &impl Env,
) -> Result<TraderView, ProgramError> {
    let margin = view_margin(accounts, buffers, env)?;
    let mut assets: [Option<AssetMargin>; MAX_MARKETS] = [None; MAX_MARKETS];
    if margin.position_count > 0 {
        for (asset, asset_id) in assets.iter_mut().zip(accounts.assets()) {
            *asset = Some(view_asset(accounts, asset_id, buffers, env)?);
        }
    }
    Ok(TraderView { margin, assets })
}

/// The trader account's health, as [`margin::trading_health`] computes it from
/// [`view_trader`].
///
/// # Errors
/// An error of [`view_trader`] or [`TraderView::health`].
pub fn trading_health<'a>(
    accounts: &Views<'a>,
    buffers: &mut CpiBuffers<'a, '_>,
    env: &impl Env,
) -> Result<TradingHealth, ProgramError> {
    view_trader(accounts, buffers, env)?.health()
}

/// Calls `call` with the Ballast account's signature.
fn signed<R>(wallet: &Wallet<'_>, call: impl FnOnce(&[Signer<'_, '_>]) -> R) -> R {
    let seeds = wallet.seeds();
    call(&[Signer::from(&seeds)])
}

/// Writes an instruction this module encodes into `buffers` and sends it to `program`.
/// Each account comes with whether the instruction changes it; none signs.
fn invoke_encoded<'a, const N: usize>(
    program_id: &Pubkey,
    accounts: [(&'a AccountInfo, bool); N],
    data: &[u8],
    buffers: &mut CpiBuffers<'a, '_>,
) -> ProgramResult {
    let infos = buffers
        .account_infos
        .get_mut(..N)
        .ok_or(ProgramError::NotEnoughAccountKeys)?;
    let metas = buffers
        .account_metas
        .get_mut(..N)
        .ok_or(ProgramError::NotEnoughAccountKeys)?;
    for ((info, meta), (account, is_writable)) in
        infos.iter_mut().zip(metas.iter_mut()).zip(accounts)
    {
        *info = account;
        *meta = AccountMeta::new(account.key(), is_writable, false);
    }
    let out = buffers
        .data
        .get_mut(..data.len())
        .ok_or(ProgramError::InvalidInstructionData)?;
    out.copy_from_slice(data);
    slice_invoke(
        &Instruction {
            program_id,
            accounts: metas,
            data: out,
        },
        infos,
    )
}

fn nonzero(amount: u64) -> Result<u64, PhoenixError> {
    if amount == 0 {
        return Err(PhoenixError::ZeroAmount);
    }
    Ok(amount)
}

#[cfg(test)]
mod tests {
    use phoenix_rise_ix::cpi::phoenix::PlaceMarketOrderArgs;

    use super::*;

    /// Discriminators from the IDLs Phoenix publishes on chain (Anchor IDL accounts of
    /// Eternal and Hawkeye), pinned here.
    const CONSUME_WITHDRAW_QUEUE: [u8; 8] = [228, 40, 211, 139, 39, 212, 116, 113];
    const VIEW_MARGIN_FOR_ASSET: [u8; 8] = [32, 18, 175, 254, 161, 237, 77, 155];

    /// Anchor's discriminator of the instruction `name`: the first 8 bytes of
    /// `sha256("global:<name>")`, the rule the pinned discriminators follow.
    fn anchors(name: &str) -> [u8; 8] {
        use sha2::{Digest, Sha256};
        let hash = Sha256::digest(format!("global:{name}").as_bytes());
        hash.get(..8)
            .and_then(|prefix| prefix.try_into().ok())
            .unwrap()
    }

    #[test]
    fn the_instructions_encoded_here_match_the_idl() {
        assert_eq!(
            PhoenixInstruction::ConsumeWithdrawQueue.discriminant(),
            CONSUME_WITHDRAW_QUEUE
        );
        assert_eq!(anchors("consume_withdraw_queue"), CONSUME_WITHDRAW_QUEUE);
        assert_eq!(anchors("view_margin_for_asset"), VIEW_MARGIN_FOR_ASSET);
        // No discriminator of `view_bbo` is pinned from an IDL: it is checked against the rule.
        assert_eq!(
            HawkeyeInstruction::ViewBbo.discriminant(),
            anchors("view_bbo")
        );
        let data = view_asset_data(0x0102_0304);
        assert_eq!(data[..8], VIEW_MARGIN_FOR_ASSET);
        assert_eq!(data[8..12], [4, 3, 2, 1]);
        assert_eq!(data[12..], [0; 4]);
    }

    #[test]
    fn the_asset_view_is_the_one_phoenix_builds() {
        use phoenix_rise_ix::hawkeye::{
            HawkeyeTraderViewAccounts, create_hawkeye_view_margin_for_asset_ix,
        };
        let accounts = HawkeyeTraderViewAccounts {
            phoenix_program_id: [1; 32].into(),
            global_config: [2; 32].into(),
            global_trader_index: vec![[3; 32].into()],
            active_trader_buffer: vec![[4; 32].into()],
            perp_asset_map: [5; 32].into(),
            trader: [6; 32].into(),
        };
        for asset_id in [0, 2, u32::MAX] {
            let ix = create_hawkeye_view_margin_for_asset_ix(accounts.clone(), asset_id);
            assert_eq!(view_asset_data(asset_id).as_slice(), ix.data);
        }
    }

    /// Threat: T-19, T-27.
    #[test]
    fn a_reduction_is_reduce_only_with_a_limit_and_no_minimum() {
        let order = reduce_only(Side::Ask, 1_423, 14_000);
        assert_eq!(
            order,
            PlaceMarketOrderArgs {
                side: Side::Ask,
                price_in_ticks: Some(14_000),
                num_base_lots: 1_423,
                num_quote_lots: None,
                min_base_lots_to_fill: 0,
                min_quote_lots_to_fill: 0,
                self_trade_behavior: SelfTradeBehavior::CancelProvide,
                match_limit: None,
                client_order_id: 0,
                last_valid_slot: None,
                order_flags: OrderFlags::ReduceOnly,
                cancel_existing: false,
            }
        );
    }

    #[test]
    fn a_withdrawal_is_paid_or_queued() {
        assert_eq!(Withdrawal::from_balances(5, 5), Ok(Withdrawal::Queued));
        assert_eq!(Withdrawal::from_balances(0, 7), Ok(Withdrawal::Paid(7)));
        assert_eq!(
            Withdrawal::from_balances(5, u64::MAX),
            Ok(Withdrawal::Paid(u64::MAX - 5))
        );
        assert_eq!(
            Withdrawal::from_balances(5, 4),
            Err(PhoenixError::UnexpectedWithdrawal)
        );
    }

    #[test]
    fn zero_is_refused() {
        assert_eq!(nonzero(0), Err(PhoenixError::ZeroAmount));
        assert_eq!(nonzero(1), Ok(1));
    }
}
