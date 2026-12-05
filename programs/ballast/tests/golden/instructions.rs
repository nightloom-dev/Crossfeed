//! Instructions (ADR 0004): `vectors/instructions.json`, for the SDK's builders, and
//! `docs/reference/instructions.md`.
//!
//! A case is an instruction a builder must produce exactly: its accounts, in order, with their
//! flags, and its data. Every case also runs on the host harness, which must return what the
//! case says: success, or the error the program refuses it with. An encoder writes the bytes
//! of any arguments; checking them is the program's job, and the SDK's before it sends.

use std::fmt::Write;

use ballast_program::error::BallastError;
use ballast_program::events;
use ballast_program::instruction::{AccountSpec, Tag};
use ballast_program::instructions::create_account::CreateAccountArgs;
use ballast_program::instructions::finish_withdrawal::PAYOUT_WINDOW_SLOTS;
use ballast_program::instructions::owner::{AmountArgs, EVENTS};
use ballast_program::instructions::trading::OrderArgs;
use ballast_program::state::{
    BallastAccount, PendingSettings, PendingWithdrawal, SETTINGS_DELAY_SECONDS, SettingsData,
};
use ballast_program::venues::kamino::{KLEND_PROGRAM_ID, KaminoConfig};
use ballast_program::venues::phoenix::address::{ETERNAL, USDC_MINT, WITHDRAW_QUEUE};
use pinocchio::program_error::ProgramError;
use pinocchio::pubkey::Pubkey;
use serde_json::{Value, json};

use crate::common::autopilot::{
    self, ABOVE_MAX, ABOVE_TRIGGER, AT_CAP, FREE, HEDGED, HEDGED_IN_BAND, REDUCED, REPAID, Venues,
    our_request, our_withdrawal, recorded,
};
use crate::common::fixtures::{
    OWNER, address, event_authority, nothing_at, owner, program, system_program, token_program,
};
use crate::common::kamino::{self, HEALTHY, JLP, ReserveKeys, USDC, Values};
use crate::common::{Account, Entry, TestEnv, phoenix, run};
use crate::json::{self, backtested, camel, hex, key, largest};
use crate::markdown::{self, Places};
use crate::source::SOURCE;

/// A time in the fixtures: 2025-12-06.
const NOW: i64 = 1_765_000_000;
/// An owner other than the fixtures'.
const ANOTHER_OWNER: Pubkey = [0xFE; 32];

/// The type of an instruction's arguments, which its data holds after the tag, and its size;
/// `None` for an instruction without arguments.
fn arguments(tag: Tag) -> Option<(&'static str, usize)> {
    match tag {
        Tag::CreateAccount => Some(("CreateAccountArgs", size_of::<CreateAccountArgs>())),
        Tag::UpdateSettings => Some(("SettingsData", size_of::<SettingsData>())),
        Tag::DepositCollateral
        | Tag::WithdrawCollateral
        | Tag::Borrow
        | Tag::Repay
        | Tag::DepositMargin
        | Tag::WithdrawMargin
        | Tag::WithdrawTokens => Some(("AmountArgs", size_of::<AmountArgs>())),
        Tag::PlaceOrder | Tag::ReducePosition => Some(("OrderArgs", size_of::<OrderArgs>())),
        Tag::OpenKamino
        | Tag::OpenPhoenix
        | Tag::ApplySettings
        | Tag::ClaimMargin
        | Tag::CancelOrders
        | Tag::CloseTokenAccount
        | Tag::WithdrawLamports
        | Tag::TopUpTrading
        | Tag::RepayLending
        | Tag::ReturnExcess
        | Tag::ReduceTrading
        | Tag::FinishWithdrawal => None,
    }
}

fn arguments_len(tag: Tag) -> usize {
    arguments(tag).map_or(0, |(_, size)| size)
}

/// `vectors/instructions.json`.
pub(crate) fn vectors() -> String {
    json::file(
        &json::about("Golden vectors for builders of Ballast instructions (ADR 0004)"),
        &[
            ("program", json!(key(&ballast_program::ID))),
            ("eventAuthority", json!(key(&events::AUTHORITY))),
        ],
        &[
            (
                "instructions",
                Tag::ALL.iter().map(|&tag| instruction(tag)).collect(),
            ),
            ("addresses", addresses()),
            ("cases", cases()),
        ],
    )
}

/// What a builder of `tag` needs to know: the tag, the accounts and the length of the
/// arguments.
fn instruction(tag: Tag) -> Value {
    json!({
        "name": camel(tag.name()),
        "tag": tag as u8,
        "permissionless": tag.is_permissionless(),
        "accounts": tag.accounts().iter().map(spec).collect::<Vec<_>>(),
        "argumentsLength": arguments_len(tag),
    })
}

fn spec(spec: &AccountSpec) -> Value {
    let mut value = json!({
        "name": camel(spec.name),
        "signer": spec.signer,
        "writable": spec.writable,
    });
    if let Some(address) = spec.address {
        value["address"] = json!(key(&address));
    }
    value
}

/// The addresses of Ballast accounts: the program address of `"account"`, the owner and the
/// index as two little-endian bytes, with the canonical bump.
fn addresses() -> Vec<Value> {
    [
        ("an owner's first account", OWNER, 0),
        ("the same owner's second account", OWNER, 1),
        ("the last account number", OWNER, u16::MAX),
        ("another owner's first account", ANOTHER_OWNER, 0),
    ]
    .iter()
    .map(|&(case, owner, index)| {
        let (address, bump) = address(&owner, index);
        json!({
            "case": case,
            "owner": key(&owner),
            "index": index,
            "address": key(&address),
            "bump": bump,
        })
    })
    .collect()
}

fn cases() -> Vec<Value> {
    let apply = apply_settings("pending settings, at the end of their delay");
    [
        account_cases(),
        venue_cases(),
        lending_cases(),
        trading_cases(),
        funds_cases(),
        vec![apply],
        remedy_cases(),
    ]
    .iter()
    .flatten()
    .map(Case::vector)
    .collect()
}

/// Cases of `create_account` and `update_settings`.
fn account_cases() -> Vec<Case> {
    let lending_first = SettingsData {
        deleverage_order: 1,
        ..backtested()
    };
    let protection_off = SettingsData {
        mode: 0,
        ..backtested()
    };
    let negative_threshold = SettingsData {
        return_threshold: (-1).into(),
        ..backtested()
    };
    vec![
        create_account(
            "an owner's first account, with the backtested settings",
            0,
            &backtested(),
            None,
        ),
        create_account("the same owner's second account", 1, &backtested(), None),
        create_account("the last account number", u16::MAX, &backtested(), None),
        create_account(
            "every field of the settings at its largest, which the program refuses",
            0,
            &largest(),
            Some(BallastError::InvalidTradingBand),
        ),
        update_settings(
            "safer settings, in force at once: lending first",
            &lending_first,
            None,
        ),
        update_settings(
            "riskier settings, which wait for the delay: protection off",
            &protection_off,
            None,
        ),
        update_settings(
            "a negative return threshold, which the program refuses",
            &negative_threshold,
            Some(BallastError::NegativeReturnThreshold),
        ),
    ]
}

/// Cases of `open_kamino` and `open_phoenix`.
fn venue_cases() -> Vec<Case> {
    vec![
        open_kamino(
            "the lending slot empty: klend creates the obligation, and the venue is pinned",
            None,
            None,
        ),
        open_kamino(
            "Kamino pinned and the obligation closed by klend: klend creates it again",
            Some(&kamino::config()),
            None,
        ),
        open_kamino(
            "Kamino pinned and the obligation open, which the program refuses",
            Some(&kamino::config()),
            Some(BallastError::VenueAlreadyOpen),
        ),
        open_phoenix("one market, the other two places unused", 1, None),
        open_phoenix("three markets", 3, None),
        open_phoenix(
            "Phoenix pinned already, which the program refuses",
            3,
            Some(BallastError::VenueAlreadyOpen),
        ),
    ]
}

/// Cases of the operations on the lending venue: an amount moved, the envelope after it, an
/// amount of nothing.
fn lending_cases() -> Vec<Case> {
    vec![
        lending(
            "1 JLP into Kamino as collateral",
            Tag::DepositCollateral,
            1_000_000,
            HEALTHY,
            None,
        ),
        lending(
            "a deposit of nothing, which the program refuses",
            Tag::DepositCollateral,
            0,
            HEALTHY,
            Some(BallastError::ZeroAmount),
        ),
        lending(
            "1,000,000 collateral units back from Kamino, the debt within the envelope after",
            Tag::WithdrawCollateral,
            1_000_000,
            HEALTHY,
            None,
        ),
        lending(
            "all the collateral back, without debt",
            Tag::WithdrawCollateral,
            u64::MAX,
            Values { debt: 0, ..HEALTHY },
            None,
        ),
        lending(
            "a withdrawal after which the debt is above the borrow cap, which the program refuses",
            Tag::WithdrawCollateral,
            1_000_000,
            Values {
                debt: 5_500,
                ..HEALTHY
            },
            Some(BallastError::AboveBorrowCap),
        ),
        lending(
            "1 USDC borrowed, the debt within the envelope after",
            Tag::Borrow,
            1_000_000,
            HEALTHY,
            None,
        ),
        lending(
            "a borrow after which the debt is above the lending trigger, which the program refuses",
            Tag::Borrow,
            1_000_000,
            Values {
                debt: 5_000,
                liquidation: 6_000,
                ..HEALTHY
            },
            Some(BallastError::AboveLendingTrigger),
        ),
        lending(
            "1 USDC of the debt repaid",
            Tag::Repay,
            1_000_000,
            HEALTHY,
            None,
        ),
        lending(
            "all of the debt repaid",
            Tag::Repay,
            u64::MAX,
            HEALTHY,
            None,
        ),
    ]
}

/// `create_account` of the owner's account number `index` with `settings`.
fn create_account(
    name: &'static str,
    index: u16,
    settings: &SettingsData,
    error: Option<BallastError>,
) -> Case {
    let args = CreateAccountArgs {
        index: index.into(),
        settings: *settings,
    };
    Case {
        name,
        tag: Tag::CreateAccount,
        args: json!({ "index": index, "settings": json::settings(settings) }),
        data: data(Tag::CreateAccount, bytemuck::bytes_of(&args)),
        accounts: vec![
            owner().writable(),
            nothing_at(address(&OWNER, index).0),
            system_program(),
            event_authority(),
            program(),
        ],
        now: NOW,
        views: Vec::new(),
        error,
    }
}

/// `update_settings` of the owner's first account, with the backtested settings in force.
fn update_settings(
    name: &'static str,
    settings: &SettingsData,
    error: Option<BallastError>,
) -> Case {
    Case {
        name,
        tag: Tag::UpdateSettings,
        args: json!({ "settings": json::settings(settings) }),
        data: data(Tag::UpdateSettings, bytemuck::bytes_of(settings)),
        accounts: vec![
            owner(),
            first_account(PendingSettings::NONE),
            event_authority(),
            program(),
        ],
        now: NOW,
        views: Vec::new(),
        error,
    }
}

/// `open_kamino` of the owner's first account, with `pinned` in its lending slot if given. A
/// refused case passes the obligation klend still holds.
fn open_kamino(
    name: &'static str,
    pinned: Option<&KaminoConfig>,
    error: Option<BallastError>,
) -> Case {
    let mut open = kamino::open();
    if error.is_some() {
        open[kamino::OPEN_OBLIGATION] = kamino::obligation_with(|_| {});
    }
    Case {
        name,
        tag: Tag::OpenKamino,
        args: json!({}),
        data: data(Tag::OpenKamino, &[]),
        accounts: [
            vec![
                owner().writable(),
                first_account_with(|state| {
                    if let Some(pinned) = pinned {
                        state.open_venue(pinned).unwrap();
                    }
                }),
            ],
            kamino::programs(),
            open,
            vec![event_authority(), program()],
        ]
        .concat(),
        now: NOW,
        views: Vec::new(),
        error,
    }
}

/// `open_phoenix` of the owner's first account with the first `markets` markets; Phoenix
/// pinned on all three already if the case is refused.
fn open_phoenix(name: &'static str, markets: usize, error: Option<BallastError>) -> Case {
    let (first, _) = address(&OWNER, 0);
    let mut open = phoenix::open(markets);
    open[0] = Account::owned(
        phoenix::TRADER,
        ETERNAL,
        phoenix::trader_data_with(&first, 32, |_| {}),
    );
    Case {
        name,
        tag: Tag::OpenPhoenix,
        args: json!({}),
        data: data(Tag::OpenPhoenix, &[]),
        accounts: [
            vec![
                owner(),
                first_account_with(|state| {
                    if error.is_some() {
                        state.open_venue(&phoenix::config(3)).unwrap();
                    }
                }),
            ],
            open,
            vec![event_authority(), program()],
        ]
        .concat(),
        now: NOW,
        views: Vec::new(),
        error,
    }
}

/// `tag`, an operation on the lending venue, of `amount` from the owner's first account, with
/// Kamino open and the obligation at `values` after it: what the host reads, as klend's CPIs
/// change nothing there.
fn lending(
    name: &'static str,
    tag: Tag,
    amount: u64,
    values: Values,
    error: Option<BallastError>,
) -> Case {
    let (first, _) = address(&OWNER, 0);
    let (mut group, at, keys): (_, _, ReserveKeys) = match tag {
        Tag::DepositCollateral | Tag::WithdrawCollateral => {
            (kamino::collateral(), kamino::COLLATERAL_TOKEN_ACCOUNT, JLP)
        }
        _ => (kamino::debt(), kamino::DEBT_TOKEN_ACCOUNT, USDC),
    };
    group[at] = Account::token(keys.token_account, keys.liquidity_mint, first, 5_000_000);
    let args = AmountArgs {
        amount: amount.into(),
    };
    Case {
        name,
        tag,
        args: json!({ "amount": amount.to_string() }),
        data: data(tag, bytemuck::bytes_of(&args)),
        accounts: [
            vec![
                owner(),
                first_account_with(|state| state.open_venue(&kamino::config()).unwrap()),
            ],
            kamino::programs(),
            kamino::refresh_with(kamino::obligation_at(values, |_| {})),
            group,
            vec![event_authority(), program()],
        ]
        .concat(),
        now: NOW,
        views: Vec::new(),
        error,
    }
}

/// Cases of the operations on the trading venue: margin moved, orders sent, the envelope
/// after a withdrawal or an order that may add to a position, arguments of nothing. Off-chain
/// Phoenix queues every withdrawal and fills no order, and Hawkeye's views return what the
/// case says.
fn trading_cases() -> Vec<Case> {
    margin_cases().into_iter().chain(order_cases()).collect()
}

/// $10,000 of equity against $1,000 of maintenance margin, from a SOL long worth $20,000:
/// 1,000%, above the backtested minimum of 600%.
const HEALTHY_TRADER: Trader = Trader {
    equity: 10_000,
    sol: 20_000,
};

/// $5,999 against $1,000: a dollar below the minimum.
const TRADER_BELOW_MINIMUM: Trader = Trader {
    equity: 5_999,
    ..HEALTHY_TRADER
};

/// Cases of `deposit_margin`, `withdraw_margin` and `claim_margin`.
fn margin_cases() -> Vec<Case> {
    vec![
        margin(
            "1 USDC to Phoenix as margin",
            Tag::DepositMargin,
            1_000_000,
            None,
            None,
        ),
        margin(
            "a deposit of nothing, which the program refuses",
            Tag::DepositMargin,
            0,
            None,
            Some(BallastError::ZeroAmount),
        ),
        margin(
            "1 USDC of margin back, queued by Phoenix, the trader within the envelope after",
            Tag::WithdrawMargin,
            1_000_000,
            Some(HEALTHY_TRADER),
            None,
        ),
        margin(
            "a withdrawal after which equity is below the trading minimum, counted as paid while \
             it waits in Phoenix's queue, which the program refuses",
            Tag::WithdrawMargin,
            4_000_000_001,
            Some(HEALTHY_TRADER),
            Some(BallastError::BelowTradingMinimum),
        ),
        margin(
            "what Phoenix paid since a queued withdrawal, back to USDC",
            Tag::ClaimMargin,
            0,
            None,
            None,
        ),
    ]
}

/// Cases of `place_order`, `reduce_position` and `cancel_orders`.
fn order_cases() -> Vec<Case> {
    let [sol, btc, eth] = phoenix::MARKETS;
    let buy = OrderArgs {
        side: 0,
        base_lots: 10.into(),
        price_limit: 16_800.into(),
    };
    let sell = OrderArgs {
        side: 1,
        price_limit: 16_000.into(),
        ..buy
    };
    vec![
        order(
            "a buy of 10 base lots of SOL up to 16,800 ticks, the trader within the envelope after",
            Tag::PlaceOrder,
            &sol,
            Some(&buy),
            Some(HEALTHY_TRADER),
            None,
        ),
        order(
            "a sell of BTC, after which equity is below the trading minimum, which the program \
             refuses",
            Tag::PlaceOrder,
            &btc,
            Some(&sell),
            Some(TRADER_BELOW_MINIMUM),
            Some(BallastError::BelowTradingMinimum),
        ),
        order(
            "an order of nothing, which the program refuses",
            Tag::PlaceOrder,
            &sol,
            Some(&OrderArgs {
                base_lots: 0.into(),
                ..buy
            }),
            None,
            Some(BallastError::ZeroAmount),
        ),
        order(
            "an order without a price limit, which the program refuses",
            Tag::PlaceOrder,
            &sol,
            Some(&OrderArgs {
                price_limit: 0.into(),
                ..buy
            }),
            None,
            Some(BallastError::InvalidInstructionData),
        ),
        order(
            "a reduce-only sell of 10 base lots of SOL down to 16,000 ticks",
            Tag::ReducePosition,
            &sol,
            Some(&sell),
            None,
            None,
        ),
        order(
            "the account's orders on ETH cancelled",
            Tag::CancelOrders,
            &eth,
            None,
            None,
            None,
        ),
    ]
}

/// A trader as Hawkeye's views report it, in dollars: its equity against $1,000 of
/// maintenance margin, from a SOL long worth `sol`.
#[derive(Clone, Copy)]
struct Trader {
    equity: i64,
    sol: i64,
}

impl Trader {
    /// What Hawkeye's views return of the trader, in the order the program reads them.
    fn views(self) -> Vec<Vec<u8>> {
        phoenix::views(
            &phoenix::margin(self.equity, 1_000, 1),
            &[phoenix::position(&phoenix::MARKETS[0], self.sol)],
        )
    }
}

/// `tag`, a margin operation on the trading venue, of `amount` from the owner's first account
/// with Phoenix open, Hawkeye reporting `trader` after it if the operation reads health.
/// `amount` is not sent with a claim, which takes no arguments.
fn margin(
    name: &'static str,
    tag: Tag,
    amount: u64,
    trader: Option<Trader>,
    error: Option<BallastError>,
) -> Case {
    let (args, bytes) = if tag == Tag::ClaimMargin {
        (json!({}), Vec::new())
    } else {
        let args = AmountArgs {
            amount: amount.into(),
        };
        (
            json!({ "amount": amount.to_string() }),
            bytemuck::bytes_of(&args).to_vec(),
        )
    };
    let mut case = trading(name, tag, &phoenix::MARKETS[0], args, &bytes, trader, error);
    if tag == Tag::WithdrawMargin {
        // Off-chain Phoenix's withdrawal pays nothing, as when it queues the request: the
        // queue holds the trader's one request for the amount, which the program reads.
        let queue = case
            .accounts
            .iter_mut()
            .find(|account| account.key == WITHDRAW_QUEUE)
            .unwrap();
        *queue = Account {
            writable: queue.writable,
            ..autopilot::withdraw_queue(&[our_request(amount)])
        };
    }
    case
}

/// `tag`, an operation on one market of the trading venue, from the owner's first account
/// with Phoenix open: `args` on `market`, Hawkeye reporting `trader` after it if the
/// operation reads health. A cancellation takes no arguments.
fn order(
    name: &'static str,
    tag: Tag,
    market: &phoenix::Market,
    args: Option<&OrderArgs>,
    trader: Option<Trader>,
    error: Option<BallastError>,
) -> Case {
    let (json, bytes) = args.map_or_else(
        || (json!({}), Vec::new()),
        |args| {
            let side = match args.side {
                0 => json!("buy"),
                1 => json!("sell"),
                other => json!(other),
            };
            (
                json!({
                    "side": side,
                    "baseLots": args.base_lots.get().to_string(),
                    "priceLimit": args.price_limit.get().to_string(),
                }),
                bytemuck::bytes_of(args).to_vec(),
            )
        },
    );
    trading(name, tag, market, json, &bytes, trader, error)
}

/// `tag` on the trading venue with `args` and `bytes` of them, on `market` for an order.
fn trading(
    name: &'static str,
    tag: Tag,
    market: &phoenix::Market,
    args: Value,
    bytes: &[u8],
    trader: Option<Trader>,
    error: Option<BallastError>,
) -> Case {
    let (first, _) = address(&OWNER, 0);
    let specs = tag.accounts();
    // The venue's accounts come after the owner and the account, before the event accounts.
    let venue = phoenix::accounts_of(&first, &specs[2..specs.len() - EVENTS.len()], market);
    Case {
        name,
        tag,
        args,
        data: data(tag, bytes),
        accounts: [
            vec![
                owner(),
                first_account_with(|state| {
                    state.open_venue(&phoenix::config(3)).unwrap();
                }),
            ],
            venue,
            vec![event_authority(), program()],
        ]
        .concat(),
        now: NOW,
        views: trader.map_or_else(Vec::new, Trader::views),
        error,
    }
}

/// The account's USDC token account, and the owner's, in the cases of the instructions on the
/// account's own funds.
const OWN_USDC: Pubkey = [0x61; 32];
const OWNERS_USDC: Pubkey = [0x62; 32];
const SOMEONE_ELSES_USDC: Pubkey = [0x63; 32];

/// Cases of `withdraw_tokens`, `close_token_account` and `withdraw_lamports`: what the account
/// holds, out to the owner.
fn funds_cases() -> Vec<Case> {
    let someone_elses = Account::token(SOMEONE_ELSES_USDC, USDC_MINT, ANOTHER_OWNER, 0);
    vec![
        withdraw_tokens(
            "400,000 base units of USDC to the owner's USDC token account",
            400_000,
            None,
            None,
        ),
        withdraw_tokens("all the source holds", u64::MAX, None, None),
        withdraw_tokens(
            "a withdrawal of nothing, which the program refuses",
            0,
            None,
            Some(BallastError::ZeroAmount),
        ),
        withdraw_tokens(
            "to a token account of someone other than the owner, which the program refuses",
            400_000,
            Some(someone_elses),
            Some(BallastError::WrongTokenAccount),
        ),
        funds(
            "an empty USDC token account of the account closed, its rent to the owner",
            Tag::CloseTokenAccount,
            json!({}),
            &[],
            vec![
                Account::token(OWN_USDC, USDC_MINT, address(&OWNER, 0).0, 0),
                token_program(),
            ],
            None,
        ),
        funds(
            "the lamports above the account's rent to the owner",
            Tag::WithdrawLamports,
            json!({}),
            &[],
            Vec::new(),
            None,
        ),
    ]
}

/// `withdraw_tokens` of `amount` from the account's USDC token account, which holds 5 USDC, to
/// `destination`, the owner's USDC token account if not given.
fn withdraw_tokens(
    name: &'static str,
    amount: u64,
    destination: Option<Account>,
    error: Option<BallastError>,
) -> Case {
    let args = AmountArgs {
        amount: amount.into(),
    };
    funds(
        name,
        Tag::WithdrawTokens,
        json!({ "amount": amount.to_string() }),
        bytemuck::bytes_of(&args),
        vec![
            Account::token(OWN_USDC, USDC_MINT, address(&OWNER, 0).0, 5_000_000),
            destination.unwrap_or_else(|| Account::token(OWNERS_USDC, USDC_MINT, OWNER, 0)),
            token_program(),
        ],
        error,
    )
}

/// `tag`, an instruction on the owner's first account's own funds, with `args` and `bytes` of
/// them, and `between` its owner and account and the event accounts.
fn funds(
    name: &'static str,
    tag: Tag,
    args: Value,
    bytes: &[u8],
    between: Vec<Account>,
    error: Option<BallastError>,
) -> Case {
    let paid = tag.accounts()[0].writable;
    Case {
        name,
        tag,
        args,
        data: data(tag, bytes),
        accounts: [
            vec![
                if paid { owner().writable() } else { owner() },
                first_account(PendingSettings::NONE),
            ],
            between,
            vec![event_authority(), program()],
        ]
        .concat(),
        now: NOW,
        views: Vec::new(),
        error,
    }
}

/// `apply_settings` of the owner's first account, which waits for riskier settings.
fn apply_settings(name: &'static str) -> Case {
    let riskier = SettingsData {
        mode: 0,
        ..backtested()
    };
    let effective_at = NOW + SETTINGS_DELAY_SECONDS;
    Case {
        name,
        tag: Tag::ApplySettings,
        args: json!({}),
        data: data(Tag::ApplySettings, &[]),
        accounts: vec![
            first_account(PendingSettings::scheduled(riskier, effective_at)),
            event_authority(),
            program(),
        ],
        now: effective_at,
        views: Vec::new(),
        error: None,
    }
}

/// Cases of the autopilot's remedies (ADR 0009), each sent by a keeper alone in its
/// transaction, on an account with both venues open and the obligation healthy. Off-chain the
/// venues move nothing, and Hawkeye's views return the trader before the action and after it.
fn remedy_cases() -> Vec<Case> {
    [
        top_up_cases(),
        repayment_cases(),
        reduction_cases(),
        finish_withdrawal_cases(),
    ]
    .into_iter()
    .flatten()
    .collect()
}

/// Cases of `top_up_trading`.
fn top_up_cases() -> Vec<Case> {
    vec![
        top_up_trading(
            "a trader at 500%, below the minimum of 600%: USDC borrowed and deposited as margin \
             up to the target of 900%",
            1_000,
            Some(1_800),
            None,
        ),
        Case {
            accounts: as_on_mainnet(Tag::TopUpTrading),
            ..top_up_trading(
                "the same top-up with the reserves as the JLP market has them on mainnet: no \
                 Pyth or Switchboard price, no debt farm, the klend program read-only in their \
                 places, and one Scope price account for both reserves",
                1_000,
                Some(1_800),
                None,
            )
        },
        top_up_trading(
            "a trader at 700%, within its band, which the program refuses",
            1_400,
            None,
            Some(BallastError::NotTriggered),
        ),
    ]
}

/// Cases of `repay_lending` and `return_excess`.
fn repayment_cases() -> Vec<Case> {
    vec![
        repayment(
            Tag::RepayLending,
            "lending at 50% of the way to liquidation, within its trigger of 75%, which the \
             program refuses",
            &Venues::healthy(Tag::RepayLending),
            FREE,
            BallastError::NotTriggered,
        ),
        repayment(
            Tag::RepayLending,
            "lending at 81% of the way to liquidation, above its trigger of 75%, while the \
             autopilot's withdrawal is pending, which the program refuses",
            &Venues {
                state: pending(our_withdrawal()),
                ..Venues::at(Tag::RepayLending, ABOVE_TRIGGER)
            },
            FREE,
            BallastError::WithdrawalPending,
        ),
        repayment(
            Tag::ReturnExcess,
            "a trader at 2,000%, above its maximum of 1,500%, while a request of the owner's \
             waits in Phoenix's queue, which the program refuses",
            &Venues {
                queue: autopilot::withdraw_queue(&[our_request(100_000_000)]),
                ..Venues::healthy(Tag::ReturnExcess)
            },
            ABOVE_MAX,
            BallastError::WithdrawalPending,
        ),
        repayment(
            Tag::ReturnExcess,
            "a trader at 2,000% while lending is above its trigger: repay_lending's case, which \
             the program refuses",
            &Venues::at(Tag::ReturnExcess, ABOVE_TRIGGER),
            ABOVE_MAX,
            BallastError::OtherRemedy,
        ),
    ]
}

/// Cases of `reduce_trading`.
fn reduction_cases() -> Vec<Case> {
    vec![
        reduce_trading(
            "a trader at 500%, below the minimum of 600%, with lending at its borrow cap: 45.08% \
             of the long in SOL sold and of the short in ETH bought back, reduce-only, at limits \
             0.5% worse than the index prices; every pinned market's order book and splines \
             taken, BTC's without a position among them",
            &Venues::at(Tag::ReduceTrading, AT_CAP),
            autopilot::reduction_views(&HEDGED, &REDUCED),
            None,
        ),
        reduce_trading(
            "the same reduction of a long in SOL with Phoenix open on two markets: this \
             program's address, read-only, in the places of the third market's order book and \
             splines",
            &Venues {
                state: autopilot::opened_on(2),
                ..Venues::at(Tag::ReduceTrading, AT_CAP)
            },
            autopilot::two_market_reduction_views(&long_in_sol(&HEDGED), &long_in_sol(&REDUCED)),
            None,
        ),
        reduce_trading(
            "a trader at 1,100%, within its band, hedging while lending is above its trigger and \
             the autopilot's withdrawal is pending, which the program refuses",
            &Venues {
                state: pending(our_withdrawal()),
                ..Venues::at(Tag::ReduceTrading, ABOVE_TRIGGER)
            },
            HEDGED_IN_BAND.views(),
            Some(BallastError::WithdrawalPending),
        ),
    ]
}

/// Cases of `finish_withdrawal`.
fn finish_withdrawal_cases() -> Vec<Case> {
    vec![
        finish_withdrawal(
            "the payout of the autopilot's withdrawal of $700 in the account's associated \
             token account of Phoenix's wrapped USDC: unwrapped, repaid, the record cleared",
            &Venues::finishing(our_withdrawal(), REPAID),
            None,
        ),
        finish_withdrawal(
            "the payout first missed: the slot noted",
            &Venues::finishing(our_withdrawal(), REPAID - 1),
            None,
        ),
        finish_withdrawal(
            "the payout missed 100 slots ago, inside the window, which the program refuses",
            &Venues::finishing(missed(100), REPAID - 1),
            Some(BallastError::PayoutNotFound),
        ),
        finish_withdrawal(
            "the payout missed 150 slots ago, at the end of the window: the record cleared \
             without repaying",
            &Venues::finishing(missed(PAYOUT_WINDOW_SLOTS), REPAID - 1),
            None,
        ),
        finish_withdrawal(
            "the request still in Phoenix's queue, which the program refuses",
            &Venues {
                queue: autopilot::withdraw_queue(&[our_request(REPAID)]),
                ..Venues::finishing(our_withdrawal(), REPAID)
            },
            Some(BallastError::WithdrawalNotPaid),
        ),
        finish_withdrawal(
            "no withdrawal of the autopilot's, which the program refuses",
            &Venues::finishing(PendingWithdrawal::NONE, REPAID),
            Some(BallastError::NoPendingWithdrawal),
        ),
    ]
}

/// The fixtures' account, both venues open, recording `withdrawal`.
fn pending(withdrawal: PendingWithdrawal) -> BallastAccount {
    let mut state = autopilot::opened();
    state.withdrawal = withdrawal;
    state
}

/// The autopilot's withdrawal of $700, its payout first missed `slots` ago.
fn missed(slots: u64) -> PendingWithdrawal {
    recorded(
        REPAID,
        TestEnv::SLOT - 200,
        Some(TestEnv::SLOT - slots),
        Tag::RepayLending,
    )
}

/// `repay_lending` or `return_excess`, `tag`, of the fixtures' account with `venues`: Hawkeye
/// reports the trader at `trader`, dollars of equity and of maintenance margin, and the
/// program refuses with `error`. Off-chain Phoenix's withdrawal does nothing, so a remedy
/// that gets that far stops there: the refusals are what the harness shows.
fn repayment(
    tag: Tag,
    name: &'static str,
    venues: &Venues,
    (equity, maintenance): (i64, u64),
    error: BallastError,
) -> Case {
    Case {
        name,
        tag,
        args: json!({}),
        data: data(tag, &[]),
        accounts: autopilot::accounts(tag, venues),
        now: NOW,
        views: autopilot::views(equity, maintenance),
        error: Some(error),
    }
}

/// `reduce_trading` of the fixtures' account with `venues`: Hawkeye's views return `views`.
fn reduce_trading(
    name: &'static str,
    venues: &Venues,
    views: Vec<Vec<u8>>,
    error: Option<BallastError>,
) -> Case {
    let tag = Tag::ReduceTrading;
    Case {
        name,
        tag,
        args: json!({}),
        data: data(tag, &[]),
        accounts: autopilot::accounts(tag, venues),
        now: NOW,
        views,
        error,
    }
}

/// `trader` with its position in SOL alone, worth what its positions are worth together.
fn long_in_sol(trader: &autopilot::Trader) -> autopilot::Trader {
    let [(lots, value), ..] = trader.positions;
    let worth: i64 = trader.positions.iter().map(|(_, value)| value.abs()).sum();
    autopilot::Trader {
        positions: [(lots, worth.max(value)), (0, 0), (0, 0)],
        ..*trader
    }
}

/// `finish_withdrawal` of the fixtures' account with `venues`.
fn finish_withdrawal(name: &'static str, venues: &Venues, error: Option<BallastError>) -> Case {
    let tag = Tag::FinishWithdrawal;
    Case {
        name,
        tag,
        args: json!({}),
        data: data(tag, &[]),
        accounts: autopilot::accounts(tag, venues),
        now: NOW,
        views: Vec::new(),
        error,
    }
}

/// `top_up_trading` of the fixtures' account: Hawkeye reports the trader at `before` dollars
/// of equity against $200 of maintenance margin, and at `after` once the deposit is in, if the
/// remedy gets that far.
fn top_up_trading(
    name: &'static str,
    before: i64,
    after: Option<i64>,
    error: Option<BallastError>,
) -> Case {
    let tag = Tag::TopUpTrading;
    Case {
        name,
        tag,
        args: json!({}),
        data: data(tag, &[]),
        accounts: autopilot::accounts(tag, &Venues::healthy(tag)),
        now: NOW,
        views: [Some(before), after]
            .into_iter()
            .flatten()
            .flat_map(|equity| autopilot::views(equity, 200))
            .collect(),
        error,
    }
}

/// The accounts of the autopilot's instruction `tag` with the reserves as the JLP market has
/// them on mainnet. Neither reserve has a Pyth or a Switchboard price, and the debt reserve has
/// no debt farm: klend takes its own program in the place of each, read-only, as its builders
/// send it. Both reserves read their prices from one Scope account.
fn as_on_mainnet(tag: Tag) -> Vec<Account> {
    let venues = Venues {
        debt_reserve: autopilot::debt_reserve_with(|reserve| {
            reserve.farm_debt = kamino::their([0; 32]);
        }),
        ..Venues::healthy(tag)
    };
    let mut accounts = autopilot::accounts(tag, &venues);
    let place = |name: &str| {
        tag.accounts()
            .iter()
            .position(|spec| spec.name == name)
            .unwrap_or_else(|| panic!("{} takes no {name}", tag.name()))
    };
    for name in [
        "collateral_pyth",
        "collateral_switchboard_price",
        "collateral_switchboard_twap",
        "debt_pyth",
        "debt_switchboard_price",
        "debt_switchboard_twap",
        "debt_obligation_farm",
        "debt_reserve_farm",
    ] {
        accounts[place(name)] = Account::program(KLEND_PROGRAM_ID);
    }
    accounts[place("debt_scope_prices")] = accounts[place("collateral_scope_prices")].clone();
    accounts
}

/// The owner's first account, writable, as `create_account` left it, with `pending`.
fn first_account(pending: PendingSettings) -> Account {
    first_account_with(|state| state.pending = pending)
}

/// The owner's first account, writable, as `create_account` left it, with `edit` made to it.
fn first_account_with(edit: impl FnOnce(&mut BallastAccount)) -> Account {
    let (key, bump) = address(&OWNER, 0);
    let mut state = BallastAccount::new(OWNER, 0, bump, backtested());
    state.event_count = 1.into();
    edit(&mut state);
    Account::owned(
        key,
        ballast_program::ID,
        bytemuck::bytes_of(&state).to_vec(),
    )
    .writable()
}

/// The data of an instruction: its tag, then its arguments.
fn data(tag: Tag, args: &[u8]) -> Vec<u8> {
    [&[tag as u8], args].concat()
}

/// A case: the instruction, its arguments as the TypeScript API writes them, its data, its
/// accounts as the harness holds them, the time it runs at, what Hawkeye's views return to it
/// on the harness, and the error the program returns.
struct Case {
    name: &'static str,
    tag: Tag,
    args: Value,
    data: Vec<u8>,
    accounts: Vec<Account>,
    now: i64,
    /// The return data of each of Hawkeye's views the instruction calls, in order: what makes
    /// the case run on the harness, not part of the vector. It must be exactly what the
    /// instruction reads.
    views: Vec<Vec<u8>>,
    error: Option<BallastError>,
}

impl Case {
    /// The vector, once the case has run on the harness with the result it states.
    fn vector(&self) -> Value {
        let case = self.name;
        assert_eq!(self.data.len(), 1 + arguments_len(self.tag), "{case}");
        let entries: Vec<Entry> = self.accounts.iter().cloned().map(Entry::from).collect();
        let env = TestEnv::at(self.now);
        phoenix::will_view(&env, &self.views);
        let outcome = run(&entries, &self.data, &env);
        let expected = self
            .error
            .map_or(Ok(()), |error| Err(ProgramError::from(error)));
        assert_eq!(outcome.result, expected, "{case}");
        assert_eq!(outcome.unread_return_data, 0, "{case}: views not read");

        let specs = self.tag.accounts();
        assert_eq!(self.accounts.len(), specs.len(), "{case}");
        let accounts: Vec<Value> = self
            .accounts
            .iter()
            .zip(specs)
            .map(|(account, spec)| {
                // A program in the place of an account a venue does without, as klend takes
                // its own, is read-only where the list says writable: the case says so.
                let placeholder = account.executable && !account.writable;
                assert!(
                    account.signer == spec.signer
                        && (account.writable == spec.writable || placeholder),
                    "{case}: {}",
                    spec.name
                );
                json!({
                    "name": camel(spec.name),
                    "address": key(&account.key),
                    "signer": account.signer,
                    "writable": account.writable,
                })
            })
            .collect();
        let mut vector = json!({
            "case": case,
            "instruction": camel(self.tag.name()),
            "args": self.args,
            "accounts": accounts,
            "data": hex(&self.data),
        });
        if let Some(error) = self.error {
            vector["error"] = json!(format!("{error:?}"));
        }
        vector
    }
}

// Reference ---------------------------------------------------------------------------------

/// `docs/reference/instructions.md`.
pub(crate) fn reference() -> String {
    let places = |name: &str| crate::place(name, "instructions.md");
    let mut text = markdown::title("Instructions");
    writeln!(
        text,
        "\n{}\n\nProgram: `{}`.\n",
        markdown::block(SOURCE.module("instruction.rs"), &places),
        key(&ballast_program::ID),
    )
    .unwrap();
    text.push_str(&markdown::table(
        [
            "Tag",
            "Instruction",
            "Who may call it",
            "Accounts",
            "Bytes of arguments",
        ],
        Tag::ALL.iter().map(|&tag| {
            [
                format!("`0x{:02x}`", tag as u8),
                format!("[`{0}`](#{0})", tag.name()),
                if tag.is_permissionless() {
                    "anyone"
                } else {
                    "the owner"
                }
                .to_owned(),
                tag.accounts().len().to_string(),
                arguments_len(tag).to_string(),
            ]
        }),
    ));
    for &tag in Tag::ALL {
        text.push_str(&section(tag, &places));
    }
    text.push_str(&constants(&places));
    text
}

/// The section of an instruction: its module's doc, its accounts, its arguments.
fn section(tag: Tag, places: Places<'_>) -> String {
    let module = format!("instructions/{}.rs", tag.name());
    // The paragraph that points to the accounts and the arguments gives way to their tables.
    let doc: Vec<&str> = markdown::paragraphs(SOURCE.module(&module))
        .filter(|paragraph| !paragraph.starts_with("Accounts: "))
        .collect();
    let mut text = format!(
        "\n## `{}`\n\nTag `0x{:02x}`.\n\n{}\n\n### Accounts\n\n",
        tag.name(),
        tag as u8,
        markdown::block(&doc.join("\n\n"), places),
    );
    text.push_str(&markdown::table(
        ["#", "Account", "Signs", "Writable", "Address", "What it is"],
        tag.accounts().iter().enumerate().map(|(index, spec)| {
            [
                index.to_string(),
                format!("`{}`", spec.name),
                yes(spec.signer),
                yes(spec.writable),
                spec.address
                    .map_or_else(String::new, |address| format!("`{}`", key(&address))),
                markdown::cell(spec.description, places),
            ]
        }),
    ));
    text.push_str("\n### Arguments\n\n");
    match arguments(tag) {
        Some((ty, size)) => {
            writeln!(text, "`{ty}`: {size} bytes after the tag.\n").unwrap();
            text.push_str(&markdown::layout(&SOURCE.layout(ty, size), 1, places));
        }
        None => text.push_str("None: the data is the tag alone.\n"),
    }
    text
}

fn yes(flag: bool) -> String {
    if flag { "yes" } else { "" }.to_owned()
}

/// The constants the instructions' docs name, with their values from the program.
fn constants(places: Places<'_>) -> String {
    assert_eq!(
        i64::try_from(SOURCE.constant("SETTINGS_DELAY_SECONDS")),
        Ok(SETTINGS_DELAY_SECONDS)
    );
    assert_eq!(SOURCE.constant("PAYOUT_WINDOW_SLOTS"), PAYOUT_WINDOW_SLOTS);
    markdown::constants(
        "##",
        [
            ("SETTINGS_DELAY_SECONDS", SETTINGS_DELAY_SECONDS.to_string()),
            ("PAYOUT_WINDOW_SLOTS", PAYOUT_WINDOW_SLOTS.to_string()),
        ],
        places,
    )
}
