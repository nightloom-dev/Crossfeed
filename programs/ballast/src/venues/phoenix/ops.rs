//! Phoenix's side of the trading role ([`crate::venues::trading`]): the accounts of each
//! operation, as an instruction lists them, and its steps.
//!
//! An operation takes one or more groups of [`super::accounts`]. The groups share accounts:
//! Eternal and the exchange's accounts, the trader account, the account's token account of
//! Phoenix's wrapped USDC, SPL Token. An instruction lists each account once, at its first
//! place ([`merge`]), and the operation finds each group's accounts there by name
//! ([`places`]). Every group is checked before anything is sent.
//!
//! - A deposit ([`DEPOSIT_MARGIN`]: [`Ember`], then [`Deposit`]): Ember wraps the USDC into
//!   Phoenix's collateral token, one for one, and Phoenix takes that into the trader account.
//!   What left the account's USDC is measured.
//! - A withdrawal ([`WITHDRAW_MARGIN`]: [`Withdraw`], [`Ember`], then [`Views`]): Phoenix pays
//!   at once, and Ember unwraps the payout into the account's USDC, measured; or Phoenix
//!   queues the request and pays nothing. Then Hawkeye's views give the trader's health, with
//!   a queued withdrawal counted as paid: Phoenix keeps the collateral until the crank pays.
//!   The queue's fee, which the crank takes from the collateral when it pays (0.50 USDC
//!   today), is not counted.
//! - A claim ([`Ember`]): Ember unwraps everything the account holds of Phoenix's collateral
//!   token, which a crank paid since a queued withdrawal, measured as it reaches the account's
//!   USDC.
//! - An order ([`PLACE_ORDER`]: [`Market`], then [`Views`]): an immediate-or-cancel order on
//!   the pinned market the order book and splines name, then Hawkeye's views. A reduce-only
//!   order or a cancellation ([`Market`]) reads nothing after.

use ballast_math::Rounding;
use phoenix_rise_ix::types::Side as PhoenixSide;
use pinocchio::account_info::AccountInfo;
use pinocchio::program_error::ProgramError;

use super::accounts::{Deposit, Ember, Market, Views, Withdraw};
use super::address::USDC_MINT;
use super::cpi::{self, Scratch, Withdrawal};
use super::error::PhoenixError;
use super::margin;
use crate::checked;
use crate::env::Env;
use crate::error::BallastError;
use crate::instruction::{AccountSpec, merge, places};
use crate::token::{self, Flow};
use crate::venues::trading::{
    MarginOperation, MarginOutcome, Order, OrderOperation, OrderOutcome, OrderSide,
};

/// The accounts of a deposit: [`Ember`]'s, then [`Deposit`]'s, each once.
pub const DEPOSIT_MARGIN: [AccountSpec; 15] = merge(&[&Ember::ACCOUNTS, &Deposit::ACCOUNTS]);
/// The accounts of a withdrawal: [`Withdraw`]'s, [`Ember`]'s, then [`Views`]', each once.
pub const WITHDRAW_MARGIN: [AccountSpec; 18] =
    merge(&[&Withdraw::ACCOUNTS, &Ember::ACCOUNTS, &Views::ACCOUNTS]);
/// The accounts of an order that may add to a position: [`Market`]'s, then [`Views`]', each
/// once.
pub const PLACE_ORDER: [AccountSpec; 10] = merge(&[&Market::ACCOUNTS, &Views::ACCOUNTS]);

const DEPOSIT_EMBER: [usize; Ember::LEN] = places(&DEPOSIT_MARGIN, &Ember::ACCOUNTS);
const DEPOSIT_DEPOSIT: [usize; Deposit::LEN] = places(&DEPOSIT_MARGIN, &Deposit::ACCOUNTS);
const WITHDRAW_WITHDRAW: [usize; Withdraw::LEN] = places(&WITHDRAW_MARGIN, &Withdraw::ACCOUNTS);
const WITHDRAW_EMBER: [usize; Ember::LEN] = places(&WITHDRAW_MARGIN, &Ember::ACCOUNTS);
const WITHDRAW_VIEWS: [usize; Views::LEN] = places(&WITHDRAW_MARGIN, &Views::ACCOUNTS);
const PLACE_MARKET: [usize; Market::LEN] = places(&PLACE_ORDER, &Market::ACCOUNTS);
const PLACE_VIEWS: [usize; Views::LEN] = places(&PLACE_ORDER, &Views::ACCOUNTS);

/// Runs `operation` for the Ballast account `ballast`. `accounts` are [`DEPOSIT_MARGIN`] for a
/// deposit, [`WITHDRAW_MARGIN`] for a withdrawal, [`Ember`]'s for a claim.
///
/// # Errors
/// - [`BallastError::WrongAccountCount`] unless `accounts` are exactly the operation's;
/// - an error of a group's checks, before anything is sent;
/// - what Ember, Phoenix or Hawkeye return, and the errors of [`cpi`] and [`margin`];
/// - [`BallastError::UnexpectedBalance`] if the account's USDC moved the other way;
/// - [`PhoenixError::WithdrawalNotQueued`] for a withdrawal Phoenix paid nothing for when its
///   queue does not hold it as the trader's one request for the amount; an error of
///   [`Withdraw::queued`];
/// - [`BallastError::ZeroAmount`] for a claim when the account holds none of Phoenix's
///   collateral token.
pub fn move_margin(
    operation: MarginOperation,
    ballast: &AccountInfo,
    accounts: &[AccountInfo],
    env: &impl Env,
) -> Result<MarginOutcome, ProgramError> {
    match operation {
        MarginOperation::Deposit(amount) => deposit(*ballast, accounts, amount),
        MarginOperation::Withdraw(amount) => withdraw(*ballast, accounts, amount, env),
        MarginOperation::Claim => claim(*ballast, accounts),
    }
}

/// Runs `operation` for the Ballast account `ballast` on the market the order book and
/// splines among `accounts` name. `accounts` are [`PLACE_ORDER`] for an order that may add to
/// a position, [`Market`]'s for a reduction or a cancellation.
///
/// # Errors
/// - [`BallastError::WrongAccountCount`] unless `accounts` are exactly the operation's;
/// - an error of a group's checks, before anything is sent: among them
///   [`super::PhoenixError::UnknownMarket`] for a market the configuration does not pin;
/// - what Phoenix or Hawkeye return, and the errors of [`cpi`] and [`margin`].
pub fn send_order(
    operation: OrderOperation,
    ballast: &AccountInfo,
    accounts: &[AccountInfo],
    env: &impl Env,
) -> Result<OrderOutcome, ProgramError> {
    match operation {
        OrderOperation::Place(order) => place(*ballast, accounts, order, env),
        OrderOperation::Reduce(order) => {
            let market = Market::new(ballast, accounts)?;
            let mut scratch = Scratch::new(ballast);
            cpi::reduce(
                &market,
                side(order.side),
                order.base_lots,
                order.price_limit,
                &mut scratch.buffers(),
            )?;
            Ok(OrderOutcome {
                asset_id: market.market().asset_id(),
                health: None,
            })
        }
        OrderOperation::Cancel => {
            let market = Market::new(ballast, accounts)?;
            let mut scratch = Scratch::new(ballast);
            cpi::cancel_all(&market, &mut scratch.buffers())?;
            Ok(OrderOutcome {
                asset_id: market.market().asset_id(),
                health: None,
            })
        }
    }
}

// The operations below take the Ballast account by value, a copy of the runtime's handle, as
// `checked::gather` copies the groups' accounts: the checked groups borrow the copies.

fn deposit(
    ballast: AccountInfo,
    accounts: &[AccountInfo],
    amount: u64,
) -> Result<MarginOutcome, ProgramError> {
    let accounts = checked::exactly::<{ DEPOSIT_MARGIN.len() }>(accounts)?;
    let ember_accounts = checked::gather(accounts, &DEPOSIT_EMBER)?;
    let deposit_accounts = checked::gather(accounts, &DEPOSIT_DEPOSIT)?;
    let ember = Ember::new(&ballast, &ember_accounts)?;
    let deposit = Deposit::new(&ballast, &deposit_accounts)?;
    let mut scratch = Scratch::new(&ballast);
    // Ember wraps one for one, so the deposit takes what the wrap gave; were it to give less,
    // Phoenix would refuse the deposit, and the transaction fail whole.
    let moved = token::measure(ember.usdc_account, Flow::Out, || {
        cpi::wrap_usdc(&ember, amount, &mut scratch.buffers())?;
        cpi::deposit(&deposit, amount, &mut scratch.buffers())
    })?;
    Ok(MarginOutcome {
        mint: USDC_MINT,
        amount: moved,
        queued: false,
        health: None,
    })
}

fn withdraw(
    ballast: AccountInfo,
    accounts: &[AccountInfo],
    amount: u64,
    env: &impl Env,
) -> Result<MarginOutcome, ProgramError> {
    let accounts = checked::exactly::<{ WITHDRAW_MARGIN.len() }>(accounts)?;
    let withdraw_accounts = checked::gather(accounts, &WITHDRAW_WITHDRAW)?;
    let ember_accounts = checked::gather(accounts, &WITHDRAW_EMBER)?;
    let views_accounts = checked::gather(accounts, &WITHDRAW_VIEWS)?;
    let withdraw = Withdraw::new(&ballast, &withdraw_accounts)?;
    let ember = Ember::new(&ballast, &ember_accounts)?;
    let views = Views::new(&ballast, &views_accounts)?;
    let mut scratch = Scratch::new(&ballast);
    let (moved, queued) = match cpi::withdraw(&withdraw, amount, &mut scratch.buffers())? {
        Withdrawal::Paid(paid) => {
            let moved = token::measure(ember.usdc_account, Flow::In, || {
                cpi::unwrap_usdc(&ember, paid, &mut scratch.buffers())
            })?;
            (moved, false)
        }
        Withdrawal::Queued => {
            // Phoenix paid nothing: its queue holds the trader's one request, for the amount,
            // or the withdrawal did neither, as for the autopilot's (review B-1).
            let queued = withdraw.queued()?;
            if queued.requests != 1 || queued.amount != amount {
                return Err(PhoenixError::WithdrawalNotQueued.into());
            }
            (amount, true)
        }
    };
    let health = cpi::trading_health(&views, &mut scratch.buffers(), env)?;
    let health = if queued {
        // Rounded up: what is still in the account is counted as gone.
        let pending = margin::usd(i128::from(amount), Rounding::Up)?;
        health
            .after_withdrawal(pending)
            .map_err(BallastError::from)?
    } else {
        health
    };
    Ok(MarginOutcome {
        mint: USDC_MINT,
        amount: moved,
        queued,
        health: Some(health),
    })
}

fn claim(ballast: AccountInfo, accounts: &[AccountInfo]) -> Result<MarginOutcome, ProgramError> {
    let ember = Ember::new(&ballast, accounts)?;
    let held = token::balance(ember.phoenix_usdc_account)?;
    if held == 0 {
        return Err(BallastError::ZeroAmount.into());
    }
    let mut scratch = Scratch::new(&ballast);
    let moved = token::measure(ember.usdc_account, Flow::In, || {
        cpi::unwrap_usdc(&ember, held, &mut scratch.buffers())
    })?;
    Ok(MarginOutcome {
        mint: USDC_MINT,
        amount: moved,
        queued: false,
        health: None,
    })
}

fn place(
    ballast: AccountInfo,
    accounts: &[AccountInfo],
    order: Order,
    env: &impl Env,
) -> Result<OrderOutcome, ProgramError> {
    let accounts = checked::exactly::<{ PLACE_ORDER.len() }>(accounts)?;
    let market_accounts = checked::gather(accounts, &PLACE_MARKET)?;
    let views_accounts = checked::gather(accounts, &PLACE_VIEWS)?;
    let market = Market::new(&ballast, &market_accounts)?;
    let views = Views::new(&ballast, &views_accounts)?;
    let mut scratch = Scratch::new(&ballast);
    cpi::place(
        &market,
        side(order.side),
        order.base_lots,
        order.price_limit,
        &mut scratch.buffers(),
    )?;
    Ok(OrderOutcome {
        asset_id: market.market().asset_id(),
        health: Some(cpi::trading_health(&views, &mut scratch.buffers(), env)?),
    })
}

/// Phoenix's side of an order: a buy is a bid, a sell an ask.
pub(super) const fn side(side: OrderSide) -> PhoenixSide {
    match side {
        OrderSide::Buy => PhoenixSide::Bid,
        OrderSide::Sell => PhoenixSide::Ask,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Where each account of `group` is in `list`, by name, at run time.
    fn found(list: &[AccountSpec], group: &[AccountSpec]) -> Vec<usize> {
        group
            .iter()
            .map(|spec| {
                list.iter()
                    .position(|listed| listed.name == spec.name)
                    .unwrap()
            })
            .collect()
    }

    #[test]
    fn each_list_names_each_account_once() {
        for list in [&DEPOSIT_MARGIN[..], &WITHDRAW_MARGIN, &PLACE_ORDER] {
            for (at, spec) in list.iter().enumerate() {
                assert_eq!(found(list, &[*spec]), [at], "{}", spec.name);
            }
        }
    }

    #[test]
    fn each_group_finds_its_accounts_in_its_list() {
        let cases: [(&[AccountSpec], &[AccountSpec], &[usize]); 7] = [
            (&DEPOSIT_MARGIN, &Ember::ACCOUNTS, &DEPOSIT_EMBER),
            (&DEPOSIT_MARGIN, &Deposit::ACCOUNTS, &DEPOSIT_DEPOSIT),
            (&WITHDRAW_MARGIN, &Withdraw::ACCOUNTS, &WITHDRAW_WITHDRAW),
            (&WITHDRAW_MARGIN, &Ember::ACCOUNTS, &WITHDRAW_EMBER),
            (&WITHDRAW_MARGIN, &Views::ACCOUNTS, &WITHDRAW_VIEWS),
            (&PLACE_ORDER, &Market::ACCOUNTS, &PLACE_MARKET),
            (&PLACE_ORDER, &Views::ACCOUNTS, &PLACE_VIEWS),
        ];
        for (list, group, places) in cases {
            assert_eq!(found(list, group), places);
            for (spec, &at) in group.iter().zip(places) {
                let listed = list[at];
                // The same account, writable if any group changes it.
                assert_eq!(listed.address, spec.address, "{}", spec.name);
                assert!(listed.writable || !spec.writable, "{}", spec.name);
            }
        }
    }

    #[test]
    fn the_first_group_keeps_its_order_and_the_others_add_what_is_new() {
        assert_eq!(DEPOSIT_EMBER, core::array::from_fn(|at| at));
        assert_eq!(WITHDRAW_WITHDRAW, core::array::from_fn(|at| at));
        assert_eq!(PLACE_MARKET, core::array::from_fn(|at| at));
        // A deposit adds Eternal's accounts and the trader account to Ember's.
        let added: Vec<&str> = DEPOSIT_MARGIN[Ember::LEN..]
            .iter()
            .map(|spec| spec.name)
            .collect();
        assert_eq!(
            added,
            [
                "eternal",
                "log_authority",
                "global_config",
                "trader_account",
                "global_vault",
                "global_trader_index",
                "active_trader_buffer",
            ]
        );
        // The views add only Hawkeye: Phoenix's accounts are the withdrawal's or the order's.
        assert_eq!(WITHDRAW_MARGIN[WITHDRAW_MARGIN.len() - 1].name, "hawkeye");
        assert_eq!(PLACE_ORDER[PLACE_ORDER.len() - 1].name, "hawkeye");
    }

    #[test]
    fn a_buy_is_a_bid_and_a_sell_an_ask() {
        assert_eq!(side(OrderSide::Buy), PhoenixSide::Bid);
        assert_eq!(side(OrderSide::Sell), PhoenixSide::Ask);
    }
}
