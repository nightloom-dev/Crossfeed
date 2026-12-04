//! The Phoenix adapter on the host: each operation's account checks, and the instruction it
//! sends, compared with the one `phoenix-rise-ix` builds off-chain and with the
//! discriminators of the IDLs Phoenix publishes on chain.
//!
//! Off-chain, Pinocchio checks a CPI's accounts and sends nothing, and there is no return
//! data: the views fail once they have sent, and a withdrawal reads as queued. The fork
//! tests send the same instructions to Phoenix's mainnet programs
//! (`fork/tests/program_phoenix.rs`).
#![allow(
    clippy::arithmetic_side_effects,
    clippy::indexing_slicing,
    clippy::unwrap_used,
    reason = "test fixtures: a bad offset or a fixture that does not build is a test bug, and \
              panics"
)]

mod host;

use std::iter;

use ballast_program::env::Syscalls;
use ballast_program::error::BallastError;
use ballast_program::instruction::AccountSpec;
use ballast_program::state::SEED;
use ballast_program::venues::phoenix::accounts::{
    Crank, Deposit, Ember, Market, Markets, Register, TRADER_DISCRIMINANT, Views, Wallet, Withdraw,
};
use ballast_program::venues::phoenix::address::{
    ACTIVE_TRADER_BUFFER, EMBER, EMBER_STATE, EMBER_VAULT, ETERNAL, GLOBAL_CONFIG,
    GLOBAL_TRADER_INDEX, GLOBAL_VAULT, HAWKEYE, LOG_AUTHORITY, MAX_POSITIONS, PERP_ASSET_MAP,
    PHOENIX_USDC_MINT, SPL_TOKEN, SYSTEM_PROGRAM, USDC_MINT, WITHDRAW_QUEUE,
};
use ballast_program::venues::phoenix::cpi::{self, Withdrawal};
use ballast_program::venues::phoenix::{PhoenixConfig, PhoenixError, PhoenixMarket};
use host::{Account, Accounts, Meta, Sent, ballast_account, capture};
use phoenix_rise_ix::cancel_orders::{CancelAllParams, create_cancel_all_ix};
use phoenix_rise_ix::deposit_funds::{DepositFundsParams, create_deposit_funds_ix};
use phoenix_rise_ix::ember_deposit::{EmberDepositParams, create_ember_deposit_ix};
use phoenix_rise_ix::ember_withdraw::{EmberWithdrawParams, create_ember_withdraw_ix};
use phoenix_rise_ix::hawkeye::{
    HawkeyeBboViewAccounts, HawkeyeTraderViewAccounts, create_hawkeye_view_bbo_ix,
    create_hawkeye_view_margin_for_asset_ix, create_hawkeye_view_margin_ix,
};
use phoenix_rise_ix::market_order::{MarketOrderParams, create_place_market_order_ix};
use phoenix_rise_ix::register_trader::{RegisterTraderParams, create_register_trader_ix};
use phoenix_rise_ix::types::{Instruction, OrderFlags, SelfTradeBehavior, Side};
use phoenix_rise_ix::withdraw_funds::{WithdrawFundsParams, create_withdraw_funds_ix};
use pinocchio::program_error::ProgramError;
use pinocchio::pubkey::Pubkey;
use pinocchio_pubkey::derive_address_const;

// Discriminators from the IDLs Phoenix publishes on chain (the Anchor IDL accounts of
// Eternal, Ember and Hawkeye), pinned here.
const REGISTER_TRADER: [u8; 8] = [75, 243, 224, 167, 1, 5, 51, 32];
const DEPOSIT_FUNDS: [u8; 8] = [202, 39, 52, 211, 53, 20, 250, 88];
const WITHDRAW_FUNDS: [u8; 8] = [241, 36, 29, 111, 208, 31, 104, 217];
const CONSUME_WITHDRAW_QUEUE: [u8; 8] = [228, 40, 211, 139, 39, 212, 116, 113];
const PLACE_MARKET_ORDER: [u8; 8] = [90, 118, 192, 252, 192, 99, 39, 145];
const CANCEL_ALL: [u8; 8] = [98, 191, 75, 220, 115, 40, 71, 237];
const EMBER_DEPOSIT: [u8; 8] = [242, 35, 198, 137, 82, 225, 242, 182];
const EMBER_WITHDRAW: [u8; 8] = [183, 18, 70, 156, 148, 109, 161, 34];
const VIEW_MARGIN: [u8; 8] = [178, 10, 124, 173, 236, 210, 117, 6];
const VIEW_MARGIN_FOR_ASSET: [u8; 8] = [32, 18, 175, 254, 161, 237, 77, 155];

const OWNER: Pubkey = [1; 32];
const STRANGER: Pubkey = [0xAB; 32];
const INDEX: u16 = 7;
const BUMP: u8 = 253;
/// The Ballast account: the program's address of `[SEED, OWNER, INDEX]` with `BUMP`.
const BALLAST: Pubkey = derive_address_const(
    &[SEED, &OWNER, &INDEX.to_le_bytes()],
    Some(BUMP),
    &ballast_program::ID,
);
const TRADER: Pubkey = [0x70; 32];
const USDC_ACCOUNT: Pubkey = [0x71; 32];
const PHOENIX_USDC_ACCOUNT: Pubkey = [0x72; 32];
/// A trader account with room for 32 positions: its header, then the positions.
const TRADER_ACCOUNT_LEN: usize = 1_520;
/// Where its header keeps its authority, its PDA index and its subaccount index.
const TRADER_AUTHORITY_AT: usize = 56;
const TRADER_PDA_INDEX_AT: usize = 154;
const TRADER_SUBACCOUNT_AT: usize = 155;

const AMOUNT: u64 = 250_000_000;
const LOTS: u64 = 1_827;
const LIMIT: u64 = 16_800;
const ETH_ASSET: u32 = 2;

fn sol() -> PhoenixMarket {
    PhoenixMarket::new([0x51; 32], [0x52; 32], 0)
}

fn eth() -> PhoenixMarket {
    PhoenixMarket::new([0x53; 32], [0x54; 32], ETH_ASSET)
}

fn config() -> PhoenixConfig {
    PhoenixConfig::new(TRADER, &[sol(), eth()]).unwrap()
}

/// The Ballast account with Phoenix open.
fn ballast() -> Account {
    ballast_account(BALLAST, OWNER, INDEX, BUMP, Some(&config()))
}

/// A trader account of `authority` as Phoenix registers it, with only the fields the adapter
/// reads set.
fn trader_data(authority: &Pubkey) -> Vec<u8> {
    let mut data = vec![0; TRADER_ACCOUNT_LEN];
    data[..8].copy_from_slice(&TRADER_DISCRIMINANT);
    data[TRADER_AUTHORITY_AT..TRADER_AUTHORITY_AT + 32].copy_from_slice(authority);
    data
}

fn trader_account() -> Account {
    Account::new(TRADER, ETERNAL, trader_data(&BALLAST)).writable()
}

/// An initialized SPL Token account of `owner` for `mint`.
fn token_data(mint: &Pubkey, owner: &Pubkey, amount: u64) -> Vec<u8> {
    let mut data = vec![0; 165];
    data[..32].copy_from_slice(mint);
    data[32..64].copy_from_slice(owner);
    data[64..72].copy_from_slice(&amount.to_le_bytes());
    data[108] = 1;
    data
}

fn token_account(key: Pubkey, mint: &Pubkey) -> Account {
    Account::new(key, SPL_TOKEN, token_data(mint, &BALLAST, 1_000)).writable()
}

/// An exchange account of Phoenix's.
fn exchange(key: Pubkey) -> Account {
    Account::new(key, ETERNAL, Vec::new())
}

/// What each account of an operation is, and how a wrong one is refused.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Role {
    /// The program the call goes to, or one it calls.
    Program,
    /// An account of the exchange, at a fixed address.
    Exchange,
    /// The Ballast account's owner, paying.
    Payer,
    /// The trader account the configuration pins.
    Trader,
    /// The trader account a registration creates: Eternal checks its address.
    NewTrader,
    /// A token account of the Ballast account: found by its mint and owner, not its address.
    Token,
    /// The order book or splines of a pinned market.
    Book,
}

impl Role {
    /// The error for an account of this role at another address.
    fn wrong_key(self) -> Option<ProgramError> {
        match self {
            Self::Program => Some(PhoenixError::WrongProgram.into()),
            Self::Exchange => Some(PhoenixError::WrongExchangeAccount.into()),
            Self::Payer => Some(BallastError::NotTheOwner.into()),
            Self::Trader => Some(PhoenixError::WrongTraderAccount.into()),
            Self::Book => Some(PhoenixError::UnknownMarket.into()),
            Self::NewTrader | Self::Token => None,
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Op {
    Register,
    Wrap,
    Unwrap,
    Deposit,
    Withdraw,
    Crank,
    Place,
    Reduce,
    /// An autopilot's reduction: an order on every pinned market ([`Markets`]).
    Reduction,
    CancelAll,
    ViewMargin,
    ViewAsset,
    Health,
}

impl Op {
    const ALL: [Self; 13] = [
        Self::Register,
        Self::Wrap,
        Self::Unwrap,
        Self::Deposit,
        Self::Withdraw,
        Self::Crank,
        Self::Place,
        Self::Reduce,
        Self::Reduction,
        Self::CancelAll,
        Self::ViewMargin,
        Self::ViewAsset,
        Self::Health,
    ];

    /// The operation's venue accounts in their documented order, with their roles.
    #[allow(
        clippy::too_many_lines,
        reason = "one list per operation, side by side as the accounts module documents them"
    )]
    fn accounts(self) -> Vec<(Role, Account)> {
        use Role::{Book, Exchange, NewTrader, Payer, Program, Token, Trader};
        let eternal = (Program, Account::program(ETERNAL));
        let log = (Exchange, exchange(LOG_AUTHORITY));
        let config = (Exchange, exchange(GLOBAL_CONFIG).writable());
        let map = (Exchange, exchange(PERP_ASSET_MAP).writable());
        let index = (Exchange, exchange(GLOBAL_TRADER_INDEX).writable());
        let buffer = (Exchange, exchange(ACTIVE_TRADER_BUFFER).writable());
        let vault = (
            Exchange,
            Account::new(GLOBAL_VAULT, SPL_TOKEN, Vec::new()).writable(),
        );
        let queue = (Exchange, exchange(WITHDRAW_QUEUE).writable());
        let token_program = (Program, Account::program(SPL_TOKEN));
        let collateral = (
            Token,
            token_account(PHOENIX_USDC_ACCOUNT, &PHOENIX_USDC_MINT),
        );
        let trader = (Trader, trader_account());
        match self {
            Self::Register => vec![
                eternal,
                log,
                (Exchange, exchange(GLOBAL_CONFIG)),
                (
                    Payer,
                    Account::new(OWNER, SYSTEM_PROGRAM, Vec::new())
                        .signer()
                        .writable(),
                ),
                (
                    NewTrader,
                    Account::new(TRADER, SYSTEM_PROGRAM, Vec::new()).writable(),
                ),
                (Program, Account::program(SYSTEM_PROGRAM)),
            ],
            Self::Wrap | Self::Unwrap => vec![
                (Program, Account::program(EMBER)),
                (Exchange, Account::new(EMBER_STATE, EMBER, Vec::new())),
                (Exchange, Account::new(USDC_MINT, SPL_TOKEN, Vec::new())),
                (
                    Exchange,
                    Account::new(PHOENIX_USDC_MINT, SPL_TOKEN, Vec::new()).writable(),
                ),
                (Token, token_account(USDC_ACCOUNT, &USDC_MINT)),
                collateral,
                (
                    Exchange,
                    Account::new(EMBER_VAULT, SPL_TOKEN, Vec::new()).writable(),
                ),
                token_program,
            ],
            Self::Deposit => vec![
                eternal,
                log,
                config,
                collateral,
                trader,
                vault,
                token_program,
                index,
                buffer,
            ],
            Self::Withdraw => vec![
                eternal,
                log,
                config,
                trader,
                map,
                vault,
                collateral,
                token_program,
                index,
                buffer,
                queue,
            ],
            Self::Crank => vec![
                eternal,
                log,
                config,
                map,
                vault,
                index,
                buffer,
                queue,
                token_program,
                collateral,
                trader,
            ],
            Self::Place | Self::Reduce | Self::CancelAll => vec![
                eternal,
                log,
                config,
                trader,
                map,
                index,
                buffer,
                (Book, exchange(eth().orderbook).writable()),
                (Book, exchange(eth().splines).writable()),
            ],
            // The configuration pins two markets: the third place holds this program, which
            // the runtime passes read-only whatever the transaction asks.
            Self::Reduction => vec![
                eternal,
                log,
                config,
                trader,
                map,
                index,
                buffer,
                (Book, exchange(sol().orderbook).writable()),
                (Book, exchange(sol().splines).writable()),
                (Book, exchange(eth().orderbook).writable()),
                (Book, exchange(eth().splines).writable()),
                (Book, Account::program(ballast_program::ID)),
                (Book, Account::program(ballast_program::ID)),
            ],
            Self::ViewMargin | Self::ViewAsset | Self::Health => [
                (Program, Account::program(HAWKEYE)),
                eternal,
                config,
                index,
                buffer,
                map,
                trader,
            ]
            .map(|(role, account)| (role, account.read_only()))
            .to_vec(),
        }
    }

    /// The operation's venue accounts, in order.
    fn venue(self) -> Vec<Account> {
        self.accounts()
            .into_iter()
            .map(|(_, account)| account)
            .collect()
    }

    /// Checks `venue` with `ballast` as the operation does, then runs the operation.
    fn run(self, ballast: &Account, venue: &[Account]) -> (Result<(), ProgramError>, Sent) {
        let accounts = Accounts::new(
            &iter::once(ballast)
                .chain(venue)
                .cloned()
                .collect::<Vec<_>>(),
        );
        let (ballast, venue) = accounts.infos().split_first().unwrap();
        match self {
            Self::Register => checked(Register::new(ballast, venue), |accounts| {
                capture(ballast, |buffers| cpi::register(&accounts, buffers))
            }),
            Self::Wrap => checked(Ember::new(ballast, venue), |accounts| {
                capture(ballast, |buffers| {
                    cpi::wrap_usdc(&accounts, AMOUNT, buffers)
                })
            }),
            Self::Unwrap => checked(Ember::new(ballast, venue), |accounts| {
                capture(ballast, |buffers| {
                    cpi::unwrap_usdc(&accounts, AMOUNT, buffers)
                })
            }),
            Self::Deposit => checked(Deposit::new(ballast, venue), |accounts| {
                capture(ballast, |buffers| cpi::deposit(&accounts, AMOUNT, buffers))
            }),
            Self::Withdraw => checked(Withdraw::new(ballast, venue), |accounts| {
                capture(ballast, |buffers| {
                    cpi::withdraw(&accounts, AMOUNT, buffers).map(drop)
                })
            }),
            Self::Crank => checked(Crank::new(ballast, venue), |accounts| {
                capture(ballast, |buffers| {
                    cpi::consume_withdraw_queue(&accounts, buffers).map(drop)
                })
            }),
            Self::Place => checked(Market::new(ballast, venue), |accounts| {
                capture(ballast, |buffers| {
                    cpi::place(&accounts, Side::Bid, LOTS, LIMIT, buffers)
                })
            }),
            Self::Reduce => checked(Market::new(ballast, venue), |accounts| {
                capture(ballast, |buffers| {
                    cpi::reduce(&accounts, Side::Ask, LOTS, LIMIT, buffers)
                })
            }),
            // A reduction on each market in turn: the last sent, ETH's, is the one captured.
            Self::Reduction => checked(Markets::new(ballast, venue), |accounts| {
                capture(ballast, |buffers| {
                    accounts
                        .markets()
                        .flatten()
                        .try_for_each(|market| cpi::reduce(market, Side::Ask, LOTS, LIMIT, buffers))
                })
            }),
            Self::CancelAll => checked(Market::new(ballast, venue), |accounts| {
                capture(ballast, |buffers| cpi::cancel_all(&accounts, buffers))
            }),
            Self::ViewMargin => checked(Views::new(ballast, venue), |accounts| {
                capture(ballast, |buffers| {
                    cpi::view_margin(&accounts, buffers, &Syscalls).map(drop)
                })
            }),
            Self::ViewAsset => checked(Views::new(ballast, venue), |accounts| {
                capture(ballast, |buffers| {
                    cpi::view_asset(&accounts, ETH_ASSET, buffers, &Syscalls).map(drop)
                })
            }),
            Self::Health => checked(Views::new(ballast, venue), |accounts| {
                capture(ballast, |buffers| {
                    cpi::trading_health(&accounts, buffers, &Syscalls).map(drop)
                })
            }),
        }
    }

    /// Runs the operation on its fixtures.
    fn sent(self) -> (Result<(), ProgramError>, Sent) {
        self.run(&ballast(), &self.venue())
    }

    /// Whether the operation reads the venue's configuration.
    fn needs_the_venue(self) -> bool {
        !matches!(self, Self::Register | Self::Wrap | Self::Unwrap)
    }
}

/// What an operation does with accounts its constructor made, or the constructor's error.
fn checked<T>(
    made: Result<T, ProgramError>,
    call: impl FnOnce(T) -> (Result<(), ProgramError>, Sent),
) -> (Result<(), ProgramError>, Sent) {
    match made {
        Ok(accounts) => call(accounts),
        Err(error) => (Err(error), Sent::default()),
    }
}

/// The Ballast account and `op`'s venue accounts, parsed.
fn accounts_of(op: Op) -> Accounts {
    Accounts::new(&iter::once(ballast()).chain(op.venue()).collect::<Vec<_>>())
}

/// `phoenix-rise-ix`'s instruction, as the program, the accounts and the data.
fn built(instruction: &Instruction) -> (Pubkey, Sent) {
    let accounts = instruction
        .accounts
        .iter()
        .map(|meta| Meta {
            key: meta.pubkey.to_bytes(),
            writable: meta.is_writable,
            signer: meta.is_signer,
        })
        .collect();
    (
        instruction.program_id.to_bytes(),
        Sent {
            accounts,
            data: instruction.data.clone(),
        },
    )
}

/// Checks that `op` sent `instruction` to `program`, and that its data opens with
/// `discriminator`.
fn assert_sends(op: Op, program: &Pubkey, instruction: &Instruction, discriminator: [u8; 8]) {
    let (_, sent) = op.sent();
    assert_eq!(built(instruction), (*program, sent.clone()), "{op:?}");
    assert_eq!(sent.data[..8], discriminator, "{op:?}");
    // The program it goes to is the one its accounts name and check.
    let (role, account) = &op.accounts()[0];
    assert_eq!((*role, account.key), (Role::Program, *program), "{op:?}");
}

#[test]
fn every_operation_runs_on_its_accounts() {
    for op in Op::ALL {
        let (result, sent) = op.sent();
        let expected = match op {
            Op::ViewMargin | Op::ViewAsset | Op::Health => {
                Err(PhoenixError::MissingReturnData.into())
            }
            _ => Ok(()),
        };
        assert_eq!(result, expected, "{op:?}");
        assert!(!sent.accounts.is_empty() && !sent.data.is_empty(), "{op:?}");
    }
}

#[test]
fn a_registration_is_phoenixs_register_trader() {
    let params = RegisterTraderParams::builder()
        .payer(OWNER.into())
        .trader(BALLAST.into())
        .trader_account(TRADER.into())
        .max_positions(MAX_POSITIONS)
        .trader_pda_index(0)
        .subaccount_index(0)
        .build()
        .unwrap();
    let instruction = create_register_trader_ix(params).unwrap();
    assert_sends(Op::Register, &ETERNAL, &instruction, REGISTER_TRADER);
    // The owner pays and signs; the Ballast account neither signs nor changes.
    let (_, sent) = Op::Register.sent();
    assert_eq!(
        sent.accounts[3..5],
        [
            Meta {
                key: OWNER,
                writable: true,
                signer: true
            },
            Meta {
                key: BALLAST,
                writable: false,
                signer: false
            },
        ]
    );
}

#[test]
fn wrapping_and_unwrapping_are_embers_deposit_and_withdraw() {
    let deposit = EmberDepositParams::builder()
        .trader(BALLAST.into())
        .usdc_mint(USDC_MINT.into())
        .canonical_mint(PHOENIX_USDC_MINT.into())
        .trader_usdc_account(USDC_ACCOUNT.into())
        .trader_phoenix_account(PHOENIX_USDC_ACCOUNT.into())
        .amount(AMOUNT)
        .build()
        .unwrap();
    let deposit = create_ember_deposit_ix(deposit).unwrap();
    assert_sends(Op::Wrap, &EMBER, &deposit, EMBER_DEPOSIT);
    let withdraw = EmberWithdrawParams::builder()
        .trader(BALLAST.into())
        .usdc_mint(USDC_MINT.into())
        .canonical_mint(PHOENIX_USDC_MINT.into())
        .trader_usdc_account(USDC_ACCOUNT.into())
        .trader_phoenix_account(PHOENIX_USDC_ACCOUNT.into())
        .amount(Some(AMOUNT))
        .build()
        .unwrap();
    let withdraw = create_ember_withdraw_ix(withdraw).unwrap();
    assert_sends(Op::Unwrap, &EMBER, &withdraw, EMBER_WITHDRAW);
}

#[test]
fn a_deposit_is_phoenixs_deposit_funds() {
    let params = DepositFundsParams::builder()
        .trader(BALLAST.into())
        .trader_account(TRADER.into())
        .canonical_mint(PHOENIX_USDC_MINT.into())
        .global_vault(GLOBAL_VAULT.into())
        .trader_token_account(PHOENIX_USDC_ACCOUNT.into())
        .global_trader_index(vec![GLOBAL_TRADER_INDEX.into()])
        .active_trader_buffer(vec![ACTIVE_TRADER_BUFFER.into()])
        .amount(AMOUNT)
        .build()
        .unwrap();
    let instruction = create_deposit_funds_ix(params).unwrap();
    assert_sends(Op::Deposit, &ETERNAL, &instruction, DEPOSIT_FUNDS);
}

#[test]
fn a_withdrawal_is_phoenixs_withdraw_funds() {
    let params = WithdrawFundsParams::builder()
        .trader(BALLAST.into())
        .trader_account(TRADER.into())
        .perp_asset_map(PERP_ASSET_MAP.into())
        .global_vault(GLOBAL_VAULT.into())
        .trader_token_account(PHOENIX_USDC_ACCOUNT.into())
        .global_trader_index(vec![GLOBAL_TRADER_INDEX.into()])
        .active_trader_buffer(vec![ACTIVE_TRADER_BUFFER.into()])
        .withdraw_queue(WITHDRAW_QUEUE.into())
        .amount(AMOUNT)
        .build()
        .unwrap();
    let instruction = create_withdraw_funds_ix(params).unwrap();
    assert_sends(Op::Withdraw, &ETERNAL, &instruction, WITHDRAW_FUNDS);
}

#[test]
fn the_crank_is_consume_withdraw_queue_as_the_idl_lists_it() {
    // `phoenix-rise-ix` has no builder for it: the IDL's accounts and flags.
    let accounts = [
        (ETERNAL, false),
        (LOG_AUTHORITY, false),
        (GLOBAL_CONFIG, true),
        (PERP_ASSET_MAP, true),
        (GLOBAL_VAULT, true),
        (GLOBAL_TRADER_INDEX, true),
        (ACTIVE_TRADER_BUFFER, true),
        (WITHDRAW_QUEUE, true),
        (SPL_TOKEN, false),
        (BALLAST, false),
        (PHOENIX_USDC_ACCOUNT, true),
        (TRADER, true),
    ]
    .map(|(key, writable)| Meta {
        key,
        writable,
        signer: false,
    });
    let (_, sent) = Op::Crank.sent();
    assert_eq!(
        sent,
        Sent {
            accounts: accounts.to_vec(),
            data: CONSUME_WITHDRAW_QUEUE.to_vec(),
        }
    );
}

/// The reduce-only sell of [`LOTS`] at [`LIMIT`] on `market`, as `phoenix-rise-ix` builds it.
fn reduce_only_sell(market: &PhoenixMarket) -> Instruction {
    let params = MarketOrderParams::builder()
        .trader(BALLAST.into())
        .trader_account(TRADER.into())
        .perp_asset_map(PERP_ASSET_MAP.into())
        .orderbook(market.orderbook.into())
        .spline_collection(market.splines.into())
        .global_trader_index(vec![GLOBAL_TRADER_INDEX.into()])
        .active_trader_buffer(vec![ACTIVE_TRADER_BUFFER.into()])
        .side(Side::Ask)
        .price_in_ticks(LIMIT)
        .num_base_lots(LOTS)
        .self_trade_behavior(SelfTradeBehavior::CancelProvide)
        .order_flags(OrderFlags::ReduceOnly)
        .build()
        .unwrap();
    create_place_market_order_ix(params).unwrap()
}

#[test]
fn a_reduction_is_a_reduce_only_market_order_with_a_limit() {
    let instruction = reduce_only_sell(&eth());
    assert_sends(Op::Reduce, &ETERNAL, &instruction, PLACE_MARKET_ORDER);
    assert_sends(Op::Reduction, &ETERNAL, &instruction, PLACE_MARKET_ORDER);
}

#[test]
fn a_reduction_takes_every_pinned_market_in_the_configurations_order() {
    let accounts = accounts_of(Op::Reduction);
    let (wallet, venue) = accounts.infos().split_first().unwrap();
    let markets = Markets::new(wallet, venue).unwrap();
    let pinned: Vec<Option<PhoenixMarket>> = markets
        .markets()
        .map(|market| market.map(|market| *market.market()))
        .collect();
    assert_eq!(pinned, [Some(sol()), Some(eth()), None]);
    // Each market's order goes to its own book.
    for (market, pinned) in markets.markets().flatten().zip([sol(), eth()]) {
        let sent = capture(wallet, |buffers| {
            cpi::reduce(market, Side::Ask, LOTS, LIMIT, buffers)
        });
        let (_, expected) = built(&reduce_only_sell(&pinned));
        assert_eq!(sent, (Ok(()), expected), "{pinned:?}");
    }
}

#[test]
fn a_reduction_takes_each_market_at_its_place_and_nothing_where_there_is_none() {
    let run = |edit: fn(&mut Vec<Account>)| {
        let mut venue = Op::Reduction.venue();
        edit(&mut venue);
        Op::Reduction.run(&ballast(), &venue)
    };
    let unknown = (Err(PhoenixError::UnknownMarket.into()), Sent::default());
    // The markets swapped: a caller does not choose which market comes first.
    assert_eq!(
        run(|venue| {
            venue.swap(7, 9);
            venue.swap(8, 10);
        }),
        unknown
    );
    // SOL's order book with ETH's splines.
    assert_eq!(run(|venue| venue[8].key = eth().splines), unknown);
    // This program's address in a pinned market's place: a caller cannot leave one out.
    assert_eq!(
        run(|venue| {
            venue[7] = Account::program(ballast_program::ID);
            venue[8] = Account::program(ballast_program::ID);
        }),
        unknown
    );
    // A pinned market's books where there is no market.
    assert_eq!(
        run(|venue| {
            venue[11] = venue[7].clone();
            venue[12] = venue[8].clone();
        }),
        unknown
    );
    // Where there is no market, this program's address is checked alone, whatever the flags.
    assert_eq!(
        run(|venue| {
            venue[11].writable = true;
            venue[12].writable = true;
        }),
        Op::Reduction.sent()
    );
}

#[test]
fn an_order_is_a_market_order_with_a_limit_that_may_add_to_a_position() {
    let params = MarketOrderParams::builder()
        .trader(BALLAST.into())
        .trader_account(TRADER.into())
        .perp_asset_map(PERP_ASSET_MAP.into())
        .orderbook(eth().orderbook.into())
        .spline_collection(eth().splines.into())
        .global_trader_index(vec![GLOBAL_TRADER_INDEX.into()])
        .active_trader_buffer(vec![ACTIVE_TRADER_BUFFER.into()])
        .side(Side::Bid)
        .price_in_ticks(LIMIT)
        .num_base_lots(LOTS)
        .self_trade_behavior(SelfTradeBehavior::CancelProvide)
        .order_flags(OrderFlags::None)
        .build()
        .unwrap();
    let instruction = create_place_market_order_ix(params).unwrap();
    assert_sends(Op::Place, &ETERNAL, &instruction, PLACE_MARKET_ORDER);
    // A reduction is the same order, reduce-only.
    let reduction = cpi::reduce_only(Side::Bid, LOTS, LIMIT);
    let order = cpi::immediate_or_cancel(Side::Bid, LOTS, LIMIT);
    assert_eq!(order.order_flags, OrderFlags::None);
    assert_eq!(reduction.order_flags, OrderFlags::ReduceOnly);
}

#[test]
fn cancelling_is_phoenixs_cancel_all() {
    let params = CancelAllParams::builder()
        .trader(BALLAST.into())
        .trader_account(TRADER.into())
        .perp_asset_map(PERP_ASSET_MAP.into())
        .orderbook(eth().orderbook.into())
        .spline_collection(eth().splines.into())
        .global_trader_index(vec![GLOBAL_TRADER_INDEX.into()])
        .active_trader_buffer(vec![ACTIVE_TRADER_BUFFER.into()])
        .build()
        .unwrap();
    let instruction = create_cancel_all_ix(params).unwrap();
    assert_sends(Op::CancelAll, &ETERNAL, &instruction, CANCEL_ALL);
}

fn view_accounts() -> HawkeyeTraderViewAccounts {
    HawkeyeTraderViewAccounts {
        phoenix_program_id: ETERNAL.into(),
        global_config: GLOBAL_CONFIG.into(),
        global_trader_index: vec![GLOBAL_TRADER_INDEX.into()],
        active_trader_buffer: vec![ACTIVE_TRADER_BUFFER.into()],
        perp_asset_map: PERP_ASSET_MAP.into(),
        trader: TRADER.into(),
    }
}

#[test]
fn the_views_are_hawkeyes() {
    let margin = create_hawkeye_view_margin_ix(view_accounts());
    assert_sends(Op::ViewMargin, &HAWKEYE, &margin, VIEW_MARGIN);
    let asset = create_hawkeye_view_margin_for_asset_ix(view_accounts(), ETH_ASSET);
    assert_sends(Op::ViewAsset, &HAWKEYE, &asset, VIEW_MARGIN_FOR_ASSET);
    // The health views the margin first, and stops there off-chain.
    assert_sends(Op::Health, &HAWKEYE, &margin, VIEW_MARGIN);
}

#[test]
fn a_markets_prices_are_hawkeyes_view_bbo() {
    // The views' accounts, then those of an order on ETH's market.
    let accounts = Accounts::new(
        &iter::once(ballast())
            .chain(Op::ViewMargin.venue())
            .chain(Op::Reduce.venue())
            .collect::<Vec<_>>(),
    );
    let (wallet, venue) = accounts.infos().split_first().unwrap();
    let (views, market) = venue.split_at(Views::LEN);
    let views = Views::new(wallet, views).unwrap();
    let market = Market::new(wallet, market).unwrap();
    let (result, sent) = capture(wallet, |buffers| {
        cpi::view_prices(&views, &market, buffers, &Syscalls).map(drop)
    });
    // Off-chain the view sets no return data.
    assert_eq!(result, Err(PhoenixError::MissingReturnData.into()));
    let bbo = create_hawkeye_view_bbo_ix(HawkeyeBboViewAccounts {
        phoenix_program_id: ETERNAL.into(),
        global_config: GLOBAL_CONFIG.into(),
        global_trader_index: vec![GLOBAL_TRADER_INDEX.into()],
        active_trader_buffer: vec![ACTIVE_TRADER_BUFFER.into()],
        perp_asset_map: PERP_ASSET_MAP.into(),
        orderbook: eth().orderbook.into(),
        spline_collection: eth().splines.into(),
    });
    assert_eq!(built(&bbo), (HAWKEYE, sent.clone()));
    // The view takes no arguments: the data is its discriminator alone. Every account is read
    // only, the market's included, though an order on it changes them.
    assert_eq!(sent.data.len(), 8);
    assert!(
        sent.accounts
            .iter()
            .all(|meta| !meta.writable && !meta.signer)
    );
}

#[test]
fn each_group_lists_its_accounts_as_the_operations_take_them() {
    let groups: [(&[AccountSpec], Op); 6] = [
        (&Ember::ACCOUNTS, Op::Wrap),
        (&Deposit::ACCOUNTS, Op::Deposit),
        (&Withdraw::ACCOUNTS, Op::Withdraw),
        (&Market::ACCOUNTS, Op::Reduce),
        (&Markets::ACCOUNTS, Op::Reduction),
        (&Views::ACCOUNTS, Op::ViewMargin),
    ];
    for (specs, op) in groups {
        let accounts = op.accounts();
        assert_eq!(specs.len(), accounts.len(), "{op:?}");
        for (spec, (role, account)) in specs.iter().zip(accounts) {
            // A place without a market holds this program, which the runtime passes read-only.
            let placeholder = account.key == ballast_program::ID;
            assert_eq!(
                spec.writable && !placeholder,
                account.writable,
                "{op:?} {}",
                spec.name
            );
            assert!(!spec.signer && !account.signer, "{op:?} {}", spec.name);
            // A program or an exchange account is at a fixed address; the adapter checks
            // every other account against the configuration or the Ballast account.
            let fixed = matches!(role, Role::Program | Role::Exchange);
            assert_eq!(spec.address.is_some(), fixed, "{op:?} {}", spec.name);
            if let Some(address) = spec.address {
                assert_eq!(address, account.key, "{op:?} {}", spec.name);
            }
            assert!(!spec.checked_by_venue, "{op:?} {}", spec.name);
        }
    }
}

#[test]
fn a_shared_account_has_the_same_name_in_every_group() {
    let groups: [&[AccountSpec]; 6] = [
        &Ember::ACCOUNTS,
        &Deposit::ACCOUNTS,
        &Withdraw::ACCOUNTS,
        &Market::ACCOUNTS,
        &Markets::ACCOUNTS,
        &Views::ACCOUNTS,
    ];
    let specs: Vec<&AccountSpec> = groups.into_iter().flatten().collect();
    for spec in &specs {
        for other in &specs {
            // The same fixed address is the same account, and so is the same name.
            let same_address = spec.address.is_some() && spec.address == other.address;
            if same_address || spec.name == other.name {
                assert_eq!(
                    (spec.name, spec.description, spec.address),
                    (other.name, other.description, other.address)
                );
            }
        }
    }
}

#[test]
fn the_ballast_account_signs_only_where_phoenix_asks_the_wallet_to() {
    for op in Op::ALL {
        let (_, sent) = op.sent();
        let wallet: Vec<&Meta> = sent
            .accounts
            .iter()
            .filter(|meta| meta.key == BALLAST)
            .collect();
        let signs = matches!(
            op,
            Op::Wrap
                | Op::Unwrap
                | Op::Deposit
                | Op::Withdraw
                | Op::Place
                | Op::Reduce
                | Op::Reduction
                | Op::CancelAll
        );
        let named = !matches!(op, Op::ViewMargin | Op::ViewAsset | Op::Health);
        assert_eq!(wallet.len(), usize::from(named), "{op:?}");
        for meta in wallet {
            assert_eq!((meta.signer, meta.writable), (signs, false), "{op:?}");
        }
        // Nothing else signs, but the owner paying for a registration.
        let others = sent
            .accounts
            .iter()
            .filter(|meta| meta.signer && meta.key != BALLAST);
        let payer = usize::from(op == Op::Register);
        assert_eq!(others.count(), payer, "{op:?}");
    }
}

#[test]
fn the_flags_sent_are_the_calls_not_the_callers() {
    // Every account passed writable: Phoenix still gets the flags of its instruction.
    for op in Op::ALL {
        let venue: Vec<Account> = op.venue().into_iter().map(Account::writable).collect();
        assert_eq!(op.run(&ballast(), &venue), op.sent(), "{op:?}");
    }
}

#[test]
fn each_operation_takes_exactly_its_accounts() {
    for op in Op::ALL {
        let venue = op.venue();
        let longer = [venue.clone(), vec![exchange(STRANGER)]].concat();
        for accounts in [&venue[..venue.len() - 1], &longer] {
            assert_eq!(
                op.run(&ballast(), accounts),
                (Err(BallastError::WrongAccountCount.into()), Sent::default()),
                "{op:?}"
            );
        }
    }
}

#[test]
fn an_account_at_another_address_is_refused_for_its_role() {
    for op in Op::ALL {
        for (at, (role, _)) in op.accounts().iter().enumerate() {
            let Some(error) = role.wrong_key() else {
                continue;
            };
            let mut venue = op.venue();
            venue[at].key = STRANGER;
            assert_eq!(
                op.run(&ballast(), &venue),
                (Err(error), Sent::default()),
                "{op:?}, account {at}"
            );
        }
    }
}

#[test]
fn an_account_the_call_changes_must_be_writable() {
    for op in Op::ALL {
        for (at, account) in op.venue().iter().enumerate() {
            if !account.writable {
                continue;
            }
            let mut venue = op.venue();
            venue[at].writable = false;
            assert_eq!(
                op.run(&ballast(), &venue),
                (Err(BallastError::NotWritable.into()), Sent::default()),
                "{op:?}, account {at}"
            );
        }
    }
}

/// A change to an account, and what it makes of it.
type Change = (&'static str, fn(&mut Account));

/// Runs `op` with its account of `role` changed by `change`, for each such account.
fn with_changed(
    op: Op,
    role: Role,
    change: impl Fn(&mut Account),
) -> Vec<(Result<(), ProgramError>, Sent)> {
    op.accounts()
        .iter()
        .enumerate()
        .filter(|(_, (of, _))| *of == role)
        .map(|(at, _)| {
            let mut venue = op.venue();
            change(&mut venue[at]);
            op.run(&ballast(), &venue)
        })
        .collect()
}

#[test]
fn the_trader_account_must_be_the_ballast_accounts() {
    let changes: [Change; 6] = [
        ("owned by another program", |account| {
            account.owner = SYSTEM_PROGRAM;
        }),
        ("another account type", |account| account.data[0] ^= 1),
        ("another authority", |account| {
            account.data[TRADER_AUTHORITY_AT] ^= 1;
        }),
        ("another PDA index", |account| {
            account.data[TRADER_PDA_INDEX_AT] = 1;
        }),
        ("a subaccount", |account| {
            account.data[TRADER_SUBACCOUNT_AT] = 1;
        }),
        ("shorter than a header", |account| {
            account.data.truncate(223);
        }),
    ];
    for op in Op::ALL.into_iter().filter(|op| op.needs_the_venue()) {
        for (what, change) in changes {
            let runs = with_changed(op, Role::Trader, change);
            assert_eq!(
                runs,
                [(Err(PhoenixError::NotTheTrader.into()), Sent::default())],
                "{op:?}: {what}"
            );
        }
    }
}

#[test]
fn token_accounts_must_be_the_ballast_accounts() {
    let changes: [Change; 7] = [
        ("owned by another program", |account| {
            account.owner = STRANGER;
        }),
        ("for another mint", |account| account.data[0] ^= 1),
        ("of another owner", |account| {
            account.data[32..64].copy_from_slice(&OWNER);
        }),
        ("frozen", |account| account.data[108] = 2),
        ("not initialized", |account| account.data[108] = 0),
        ("with extensions", |account| account.data.push(0)),
        ("short", |account| account.data.truncate(72)),
    ];
    let ops = [Op::Wrap, Op::Unwrap, Op::Deposit, Op::Withdraw, Op::Crank];
    for op in ops {
        for (what, change) in changes {
            for run in with_changed(op, Role::Token, change) {
                assert_eq!(
                    run,
                    (Err(PhoenixError::WrongTokenAccount.into()), Sent::default()),
                    "{op:?}: {what}"
                );
            }
        }
    }
    // Any token account of the Ballast account for the mint will do, at any address.
    for op in ops {
        for (result, sent) in with_changed(op, Role::Token, |account| account.key = STRANGER) {
            assert_eq!(result, op.sent().0, "{op:?}");
            assert!(sent.accounts.iter().any(|meta| meta.key == STRANGER));
        }
    }
}

#[test]
fn only_a_pinned_market_is_traded_and_whole() {
    for op in [Op::Place, Op::Reduce, Op::CancelAll] {
        // SOL's order book with ETH's splines.
        let mut venue = op.venue();
        venue[7].key = sol().orderbook;
        assert_eq!(
            op.run(&ballast(), &venue),
            (Err(PhoenixError::UnknownMarket.into()), Sent::default()),
            "{op:?}"
        );
        // SOL, the other pinned market, whole.
        venue[8].key = sol().splines;
        assert_eq!(op.run(&ballast(), &venue).0, Ok(()), "{op:?}");
    }
    let accounts = accounts_of(Op::Reduce);
    let (wallet, venue) = accounts.infos().split_first().unwrap();
    let market = Market::new(wallet, venue).unwrap();
    assert_eq!(*market.market(), eth());
}

#[test]
fn the_payer_is_the_owner_signing() {
    let payer = |change: fn(&mut Account)| with_changed(Op::Register, Role::Payer, change);
    assert_eq!(
        payer(|account| account.signer = false),
        [(Err(BallastError::MissingSignature.into()), Sent::default())]
    );
    assert_eq!(
        payer(|account| account.key = STRANGER),
        [(Err(BallastError::NotTheOwner.into()), Sent::default())]
    );
}

#[test]
fn the_ballast_account_must_be_the_programs_with_phoenix_open() {
    let closed = ballast_account(BALLAST, OWNER, INDEX, BUMP, None);
    let foreign = Account {
        owner: STRANGER,
        ..ballast()
    };
    for op in Op::ALL {
        let (result, _) = op.run(&closed, &op.venue());
        if op.needs_the_venue() {
            assert_eq!(result, Err(BallastError::VenueNotOpen.into()), "{op:?}");
        } else {
            assert_eq!(result, op.sent().0, "{op:?}");
        }
        assert_eq!(
            op.run(&foreign, &op.venue()),
            (Err(BallastError::WrongAccountOwner.into()), Sent::default()),
            "{op:?}"
        );
    }
    // Another Ballast account with this configuration, and token accounts of its own: the
    // trader account's authority is still this one.
    let other = ballast_account(STRANGER, OWNER, INDEX, BUMP, Some(&config()));
    for op in Op::ALL.into_iter().filter(|op| op.needs_the_venue()) {
        let venue: Vec<Account> = op
            .accounts()
            .into_iter()
            .map(|(role, mut account)| {
                if role == Role::Token {
                    account.data[32..64].copy_from_slice(&STRANGER);
                }
                account
            })
            .collect();
        assert_eq!(
            op.run(&other, &venue),
            (Err(PhoenixError::NotTheTrader.into()), Sent::default()),
            "{op:?}"
        );
    }
}

#[test]
fn zero_is_refused_before_anything_is_sent() {
    let refused = (Err(PhoenixError::ZeroAmount.into()), Sent::default());
    let accounts = accounts_of(Op::Wrap);
    let (wallet, venue) = accounts.infos().split_first().unwrap();
    let ember = Ember::new(wallet, venue).unwrap();
    assert_eq!(
        capture(wallet, |buffers| cpi::wrap_usdc(&ember, 0, buffers)),
        refused
    );
    assert_eq!(
        capture(wallet, |buffers| cpi::unwrap_usdc(&ember, 0, buffers)),
        refused
    );

    let accounts = accounts_of(Op::Deposit);
    let (wallet, venue) = accounts.infos().split_first().unwrap();
    let deposit = Deposit::new(wallet, venue).unwrap();
    assert_eq!(
        capture(wallet, |buffers| cpi::deposit(&deposit, 0, buffers)),
        refused
    );

    let accounts = accounts_of(Op::Withdraw);
    let (wallet, venue) = accounts.infos().split_first().unwrap();
    let withdraw = Withdraw::new(wallet, venue).unwrap();
    assert_eq!(
        capture(wallet, |buffers| cpi::withdraw(&withdraw, 0, buffers)
            .map(drop)),
        refused
    );

    let accounts = accounts_of(Op::Reduce);
    let (wallet, venue) = accounts.infos().split_first().unwrap();
    let market = Market::new(wallet, venue).unwrap();
    for (lots, limit) in [(0, LIMIT), (LOTS, 0)] {
        assert_eq!(
            capture(wallet, |buffers| cpi::reduce(
                &market,
                Side::Bid,
                lots,
                limit,
                buffers
            )),
            refused
        );
        assert_eq!(
            capture(wallet, |buffers| cpi::place(
                &market,
                Side::Bid,
                lots,
                limit,
                buffers
            )),
            refused
        );
    }
}

#[test]
fn off_chain_a_withdrawal_reads_as_queued() {
    // Nothing moves off-chain: the balance is the same after the call as before it.
    let accounts = accounts_of(Op::Withdraw);
    let (wallet, venue) = accounts.infos().split_first().unwrap();
    let withdraw = Withdraw::new(wallet, venue).unwrap();
    let (result, _) = capture(wallet, |buffers| cpi::withdraw(&withdraw, AMOUNT, buffers));
    assert_eq!(result, Ok(Withdrawal::Queued));

    let accounts = accounts_of(Op::Crank);
    let (wallet, venue) = accounts.infos().split_first().unwrap();
    let crank = Crank::new(wallet, venue).unwrap();
    let (result, _) = capture(wallet, |buffers| {
        cpi::consume_withdraw_queue(&crank, buffers)
    });
    assert_eq!(result, Ok(Withdrawal::Queued));
}

#[test]
fn the_wallet_signs_with_the_seeds_of_its_address() {
    let accounts = Accounts::new(&[ballast()]);
    let wallet = Wallet::new(&accounts.infos()[0]).unwrap();
    assert_eq!(wallet.owner(), &OWNER);
    let seeds = wallet.seeds();
    let [seed, owner, index, bump] = seeds.each_ref().map(|seed| &**seed);
    assert_eq!(
        (seed, owner, index),
        (SEED, &OWNER[..], &INDEX.to_le_bytes()[..])
    );
    assert_eq!(
        derive_address_const(&[seed, owner, index], Some(bump[0]), &ballast_program::ID),
        BALLAST
    );
}

#[test]
fn the_views_cover_the_pinned_markets_in_order() {
    let accounts = accounts_of(Op::ViewMargin);
    let (wallet, venue) = accounts.infos().split_first().unwrap();
    let views = Views::new(wallet, venue).unwrap();
    assert_eq!(views.assets().collect::<Vec<_>>(), [0, ETH_ASSET]);
}
