//! The owner's whole exit (threat model T-60): close-all's steps (ADR 0013) as the owner's
//! transactions, through the program's SBF build, from an account with debt on Kamino and
//! shorts on Phoenix to everything in the owner's wallet. How long the worst exit takes sizes
//! the upgrade time lock (ADR 0014), which must outlast it.
//!
//! The steps go in ADR 0013's order, each packed into as few transactions as fit a packet
//! without a lookup table, as the CLI packs them:
//! 1. each pinned market's whole position, reduce-only, limited to the index price worsened by
//!    the account's slippage;
//! 2. the margin: all of it if Phoenix pays at once; otherwise all less the enqueueing fee,
//!    and once the budget covers it, the crank and `claim_margin`;
//! 3. `repay(ALL)`, the owner's own USDC topping up what the account lacks by a plain transfer
//!    in the same transaction;
//! 4. `withdraw_collateral(ALL)`: klend closes the obligation and returns its rent to the
//!    account;
//! 5. the tokens to the owner's wallet, the emptied token accounts closed, and last the
//!    account's lamports above its rent.
//!
//! What they show:
//! - With Phoenix paying at once, five transactions, all three markets' reductions in the
//!   first. A calm market and a crash take the same steps; after a crash the hedge's profit
//!   pays part of the debt.
//! - With Phoenix's budget spent, one more transaction, and the slots its budget takes to
//!   refill for the margin and the fee: a few for an account's margin, at 450 USDC a slot on
//!   the snapshot.
//! - Phoenix's queue pays in order. The crank for a request behind another pays nothing,
//!   whatever the budget, until the one ahead is cranked: the exit waits on whoever cranks
//!   the requests ahead. A run on Phoenix that queued its whole vault drains in hours.
//! - A trader Phoenix froze closes its positions, which only reduce risk, and keeps its margin;
//!   the collateral leaves with the owner's USDC repaying the debt.

use ballast_fork::phoenix::TraderCapabilityFlags;
use ballast_fork::{
    AccountMeta, Address, Instruction, MAX_TRANSACTION_SIZE, Signer as _, transaction_size,
};
use ballast_math::Bps;
use ballast_program::instruction::Tag;
use ballast_program::instructions::finish_withdrawal::PAYOUT_WINDOW_SLOTS;
use ballast_program::state::BallastAccount;
use ballast_program::venues::phoenix::address::{PHOENIX_USDC_MINT, USDC_MINT};
use ballast_program::venues::phoenix::reduce::price_limit;
use ballast_program::venues::trading::OrderSide;
use ballast_program::{system, token};

use crate::account::{Ballast, SYMBOLS, address, compute_limit, compute_price, settings};
use crate::autopilot::{
    AT_THE_CAP, COLLATERAL, Plan, crash, debt, fill_withdraw_budget, follow, keeper, set_up,
    uncross,
};
use crate::client::{Places, TOKEN, amount, refused};
use crate::trading::{BUY, SELL, order, wait, wait_out_cooldown};

/// The slippage close-all takes where the account's own is zero: 100 basis points.
const DEFAULT_SLIPPAGE: u32 = 100;
/// A slot on mainnet, in milliseconds.
const SLOT_MILLIS: u64 = 400;
/// The shortest upgrade time lock ADR 0014 allows, in hours.
const SHORTEST_TIME_LOCK_HOURS: u64 = 24;
/// The owner's own USDC, beside what the account borrowed and sent it: it pays what the
/// trades' fees and spread took, when the exit repays the debt.
const OWN_USDC: u64 = 100 * TOKEN;
/// Phoenix's refusal of margin in or out of a frozen trader (`TraderCapabilityDenied`).
const CAPABILITY_DENIED: u32 = 16_385;
/// What Phoenix's crank logs when the request at the queue's head is not the one of the
/// trader it names.
const NOT_AT_THE_HEAD: &str = "Withdraw request key does not match trader account key";

/// One transaction of the exit: the instructions it carried, by name, its bytes and its
/// compute units.
#[derive(Debug)]
struct Sent {
    names: Vec<&'static str>,
    size: usize,
    units: u64,
}

/// The owner's exit as it goes: the transactions sent, and the slots waited for Phoenix.
#[derive(Debug, Default)]
pub(crate) struct Exit {
    sent: Vec<Sent>,
    waited: u64,
}

impl Exit {
    /// Sends `units` as the owner's transactions, in order, each holding as many as fit a
    /// packet beside the compute budget's two.
    fn send(&mut self, ballast: &mut Ballast, units: Vec<(&'static str, Instruction)>) {
        let owner = ballast.owner.pubkey();
        let mut packed: Vec<(&'static str, Instruction)> = Vec::new();
        for unit in units {
            let mut tried: Vec<Instruction> = packed
                .iter()
                .map(|(_, instruction)| instruction.clone())
                .collect();
            tried.push(unit.1.clone());
            if !packed.is_empty() && size(&owner, &tried) > MAX_TRANSACTION_SIZE {
                self.flush(ballast, std::mem::take(&mut packed));
            }
            packed.push(unit);
        }
        if !packed.is_empty() {
            self.flush(ballast, packed);
        }
    }

    /// Sends `packed` as one transaction of the owner's.
    fn flush(&mut self, ballast: &mut Ballast, packed: Vec<(&'static str, Instruction)>) {
        let (names, instructions): (Vec<_>, Vec<_>) = packed.into_iter().unzip();
        let mut sent = vec![compute_limit(), compute_price()];
        sent.extend(instructions);
        let owner = ballast.owner.insecure_clone();
        let receipt = ballast
            .fork
            .send_versioned(&owner, &sent, &[], &[])
            .unwrap_or_else(|error| panic!("{names:?}: {error:#?}"));
        self.sent.push(Sent {
            names,
            size: receipt.size,
            units: receipt.compute_units,
        });
    }

    /// Waits `slots` for Phoenix.
    fn wait(&mut self, ballast: &mut Ballast, slots: u64) {
        wait(&mut ballast.fork, slots);
        self.waited += slots;
    }

    /// The instructions of each transaction, by name.
    fn names(&self) -> Vec<Vec<&'static str>> {
        self.sent.iter().map(|sent| sent.names.clone()).collect()
    }

    /// Prints the exit, transaction by transaction.
    pub(crate) fn print(&self, case: &str) {
        println!(
            "{case}: {} transactions, {} slots waited for Phoenix ({})",
            self.sent.len(),
            self.waited,
            tenths(self.waited, 1_000, "s")
        );
        for (at, sent) in self.sent.iter().enumerate() {
            println!(
                "  {}. {}: {} bytes, {} CU",
                at + 1,
                sent.names.join(", "),
                sent.size,
                sent.units
            );
        }
    }
}

/// `slots` at mainnet's pace, in `unit`'s milliseconds, to a tenth.
fn tenths(slots: u64, unit: u64, name: &str) -> String {
    let tenths = slots * SLOT_MILLIS * 10 / unit;
    format!("{}.{} {name}", tenths / 10, tenths % 10)
}

/// The bytes `instructions` take in a transaction of `payer`'s, after the compute budget.
fn size(payer: &Address, instructions: &[Instruction]) -> usize {
    let mut sent = vec![compute_limit(), compute_price()];
    sent.extend_from_slice(instructions);
    transaction_size(payer, &sent, &[]).unwrap()
}

/// An account as [`AT_THE_CAP`] sets it up, its owner holding [`OWN_USDC`] of its own beside
/// what the account sent it.
fn account(name: &str) -> Ballast {
    let mut ballast = set_up(name, &AT_THE_CAP);
    let owner = ballast.owner.pubkey();
    let held = owners(&ballast, &USDC_MINT);
    ballast
        .fork
        .set_token_balance(&owner, &address(&USDC_MINT), held + OWN_USDC)
        .unwrap();
    ballast
}

/// Step 1: a reduce-only order for each pinned market's whole position.
fn positions(ballast: &mut Ballast, exit: &mut Exit) {
    let trader = ballast.trader();
    let slippage = match ballast.state().settings.max_slippage.get() {
        0 => DEFAULT_SLIPPAGE,
        slippage => slippage,
    };
    let mut units = Vec::new();
    for symbol in SYMBOLS {
        let position = ballast.fork.phoenix().position(&trader, symbol).unwrap();
        if position == 0 {
            continue;
        }
        let market = ballast.fork.phoenix().market(symbol).unwrap();
        let index = ballast
            .fork
            .phoenix()
            .bbo(&market)
            .unwrap()
            .index_price_ticks;
        let (side, code) = if position < 0 {
            (OrderSide::Buy, BUY)
        } else {
            (OrderSide::Sell, SELL)
        };
        let limit = price_limit(side, index, Bps::new(slippage));
        let places = Places::new()
            .with("orderbook", market.orderbook)
            .with("splines", market.splines);
        units.push((
            "reduce_position",
            ballast.instruction(
                Tag::ReducePosition,
                &places,
                &order(code, position.unsigned_abs(), limit),
            ),
        ));
    }
    exit.send(ballast, units);
    for symbol in SYMBOLS {
        assert_eq!(
            ballast.fork.phoenix().position(&trader, symbol).unwrap(),
            0,
            "{symbol}"
        );
    }
}

/// Phoenix's budget for a withdrawal now: what it held at its last update, refilled since at
/// its pace, up to its maximum.
fn budget_now(ballast: &mut Ballast) -> u64 {
    let limits = ballast.fork.phoenix().withdrawal_limits().unwrap();
    let elapsed = ballast.fork.clock().slot - limits.updated_slot;
    limits
        .remaining_budget
        .saturating_add(elapsed.saturating_mul(limits.replenish_per_slot))
        .min(limits.max_budget)
}

/// The margin Phoenix lets the trader withdraw.
pub(crate) fn withdrawable(ballast: &mut Ballast) -> u64 {
    let trader = ballast.trader();
    ballast
        .fork
        .phoenix()
        .margin(trader.address)
        .unwrap()
        .withdrawable_collateral_quote_lots
}

/// Step 2: the margin, as ADR 0013 takes it. Returns the amount queued, if Phoenix could not
/// pay at once: all the margin less the enqueueing fee, so that the crank can pay it.
fn margin(ballast: &mut Ballast, exit: &mut Exit) -> Option<u64> {
    let trader = ballast.trader();
    let withdrawable = withdrawable(ballast);
    let limits = ballast.fork.phoenix().withdrawal_limits().unwrap();
    let at_once = limits.queued == 0 && budget_now(ballast) >= withdrawable;
    let requested = if at_once {
        withdrawable
    } else {
        withdrawable - limits.enqueueing_fee
    };
    let usdc_before = ballast.balance(&USDC_MINT);
    let withdraw = ballast.instruction(Tag::WithdrawMargin, &Places::new(), &amount(requested));
    exit.send(ballast, vec![("withdraw_margin", withdraw)]);
    let queued = ballast.fork.phoenix().queued_withdrawal(&trader).unwrap();
    if at_once {
        assert_eq!(queued, None);
        assert_eq!(ballast.balance(&USDC_MINT), usdc_before + requested);
        None
    } else {
        assert_eq!(queued, Some(requested));
        Some(requested)
    }
}

/// Step 2, queued: waits until Phoenix's budget covers the request and its fee, then sends the
/// crank and `claim_margin` in one transaction.
fn claim(ballast: &mut Ballast, exit: &mut Exit, requested: u64) {
    let limits = ballast.fork.phoenix().withdrawal_limits().unwrap();
    let short = (requested + limits.enqueueing_fee).saturating_sub(budget_now(ballast));
    if short > 0 {
        exit.wait(ballast, short.div_ceil(limits.replenish_per_slot) + 1);
    }
    let trader = ballast.trader();
    let wrapped = ballast.token_account(&PHOENIX_USDC_MINT);
    let crank = ballast
        .fork
        .phoenix()
        .consume_withdraw_queue_instruction(&trader, wrapped)
        .unwrap();
    let usdc_before = ballast.balance(&USDC_MINT);
    let claim = ballast.instruction(Tag::ClaimMargin, &Places::new(), &[]);
    exit.send(ballast, vec![("crank", crank), ("claim_margin", claim)]);
    assert_eq!(
        ballast.fork.phoenix().queued_withdrawal(&trader).unwrap(),
        None
    );
    assert_eq!(ballast.balance(&USDC_MINT), usdc_before + requested);
}

/// SPL Token's `Transfer` of `amount` from `source` to `destination`, `authority` signing.
fn transfer(source: Address, destination: Address, authority: Address, amount: u64) -> Instruction {
    /// `Transfer`'s instruction index.
    const TRANSFER: u8 = 3;
    let mut data = vec![TRANSFER];
    data.extend_from_slice(&amount.to_le_bytes());
    Instruction {
        program_id: address(&token::ID),
        accounts: vec![
            AccountMeta::new(source, false),
            AccountMeta::new(destination, false),
            AccountMeta::new_readonly(authority, true),
        ],
        data,
    }
}

/// Step 3: `repay(ALL)`, the owner's USDC topping up what the account lacks of the debt and
/// the allowance for interest until it lands: 0.01% and one unit (ADR 0013). Returns the
/// top-up.
fn repay(ballast: &mut Ballast, exit: &mut Exit) -> u64 {
    let owed = debt(ballast);
    let allowance = owed / 10_000 + 1;
    let top_up = (owed + allowance).saturating_sub(ballast.balance(&USDC_MINT));
    let mut units = Vec::new();
    if top_up > 0 {
        let owner = ballast.owner.pubkey();
        let wallet = ballast
            .fork
            .token_account(&owner, &address(&USDC_MINT))
            .unwrap();
        let account = ballast.token_account(&USDC_MINT);
        units.push(("top-up", transfer(wallet, account, owner, top_up)));
    }
    units.push((
        "repay",
        ballast.instruction(Tag::Repay, &Places::new(), &amount(u64::MAX)),
    ));
    exit.send(ballast, units);
    assert_eq!(debt(ballast), 0);
    top_up
}

/// Step 4: `withdraw_collateral(ALL)`. klend closes the obligation and returns its rent to the
/// account.
fn collateral(ballast: &mut Ballast, exit: &mut Exit) {
    let obligation = ballast.places.get("obligation").unwrap();
    let obligations_rent = ballast.lamports(&obligation);
    let before = ballast.lamports(&ballast.account);
    let withdraw = ballast.instruction(Tag::WithdrawCollateral, &Places::new(), &amount(u64::MAX));
    exit.send(ballast, vec![("withdraw_collateral", withdraw)]);
    assert_eq!(ballast.lamports(&obligation), 0);
    assert_eq!(
        ballast.lamports(&ballast.account),
        before + obligations_rent
    );
}

/// The associated token program's `CreateIdempotent`: the owner creates its own associated
/// token account of `mint` unless it exists.
fn create_owners(ballast: &Ballast, mint: &[u8; 32]) -> Instruction {
    /// `CreateIdempotent`'s instruction index.
    const CREATE_IDEMPOTENT: u8 = 1;
    let owner = ballast.owner.pubkey();
    Instruction {
        program_id: address(&token::ASSOCIATED_TOKEN_ID),
        accounts: vec![
            AccountMeta::new(owner, true),
            AccountMeta::new(
                ballast.fork.token_account(&owner, &address(mint)).unwrap(),
                false,
            ),
            AccountMeta::new_readonly(owner, false),
            AccountMeta::new_readonly(address(mint), false),
            AccountMeta::new_readonly(address(&system::ID), false),
            AccountMeta::new_readonly(address(&token::ID), false),
        ],
        data: vec![CREATE_IDEMPOTENT],
    }
}

/// The mints of the account's token accounts: JLP, USDC and Phoenix's USDC.
fn mints(ballast: &Ballast) -> [[u8; 32]; 3] {
    let jlp = ballast
        .places
        .get("collateral_liquidity_mint")
        .unwrap()
        .to_bytes();
    [jlp, USDC_MINT, PHOENIX_USDC_MINT]
}

/// The rent the account's own data needs: what stays in it after the exit.
fn rent(ballast: &Ballast) -> u64 {
    ballast
        .fork
        .svm()
        .minimum_balance_for_rent_exemption(BallastAccount::LEN)
}

/// Step 5: each of the account's token accounts emptied into the owner's wallet, then closed;
/// last, the account's lamports above its rent.
fn tokens(ballast: &mut Ballast, exit: &mut Exit) {
    let owner = ballast.owner.pubkey();
    let mut units = Vec::new();
    let mut emptied = Vec::new();
    for mint in mints(ballast) {
        let source = ballast.token_account(&mint);
        if ballast.fork.account(&source).is_none() {
            continue;
        }
        if ballast.balance(&mint) > 0 {
            units.push(("create_idempotent", create_owners(ballast, &mint)));
            let to_owner = Places::new().with("source", source).with(
                "destination",
                ballast.fork.token_account(&owner, &address(&mint)).unwrap(),
            );
            units.push((
                "withdraw_tokens",
                ballast.instruction(Tag::WithdrawTokens, &to_owner, &amount(u64::MAX)),
            ));
        }
        emptied.push(source);
    }
    for source in emptied {
        units.push((
            "close_token_account",
            ballast.instruction(
                Tag::CloseTokenAccount,
                &Places::new().with("token_account", source),
                &[],
            ),
        ));
    }
    if ballast.lamports(&ballast.account) > rent(ballast) {
        units.push((
            "withdraw_lamports",
            ballast.instruction(Tag::WithdrawLamports, &Places::new(), &[]),
        ));
    }
    exit.send(ballast, units);
}

/// Steps 3 to 5. Returns the owner's top-up.
fn debt_collateral_and_tokens(ballast: &mut Ballast, exit: &mut Exit) -> u64 {
    let top_up = repay(ballast, exit);
    collateral(ballast, exit);
    tokens(ballast, exit);
    top_up
}

/// What the owner's wallet holds of `mint`.
fn owners(ballast: &Ballast, mint: &[u8; 32]) -> u64 {
    ballast
        .fork
        .token_balance(&ballast.owner.pubkey(), &address(mint))
        .unwrap()
}

/// What the owner's wallet holds of the collateral's mint.
fn owners_jlp(ballast: &Ballast) -> u64 {
    let [jlp, ..] = mints(ballast);
    owners(ballast, &jlp)
}

/// Nothing is left on Kamino or in the account: no obligation, no token account, and the
/// account's lamports at its rent. The owner's wallet holds the collateral, 10,000 JLP, beside
/// the `jlp_before` it held.
fn kamino_and_the_account_are_empty(ballast: &Ballast, jlp_before: u64) {
    let obligation = ballast.places.get("obligation").unwrap();
    assert_eq!(ballast.lamports(&obligation), 0);
    for mint in mints(ballast) {
        let account = ballast.token_account(&mint);
        assert!(ballast.fork.account(&account).is_none(), "{account}");
    }
    assert_eq!(ballast.lamports(&ballast.account), rent(ballast));
    assert!(
        owners_jlp(ballast) + 1 >= jlp_before + COLLATERAL,
        "{} of {COLLATERAL} back",
        owners_jlp(ballast) - jlp_before
    );
}

/// Nothing is left anywhere: Kamino and the account empty, and on Phoenix no margin and no
/// request.
fn nothing_is_left(ballast: &mut Ballast, jlp_before: u64) {
    kamino_and_the_account_are_empty(ballast, jlp_before);
    let trader = ballast.trader();
    assert_eq!(ballast.fork.phoenix().collateral(&trader).unwrap(), 0);
    assert_eq!(
        ballast.fork.phoenix().queued_withdrawal(&trader).unwrap(),
        None
    );
}

/// The owner's whole exit from any state the account can reach, as close-all takes it
/// (ADR 0013), the withdrawals in flight settled first ([`settle`]): the positions, the margin,
/// the debt with the owner's own USDC topping up what the account lacks, the collateral, the
/// tokens and the lamports above the rent. Checks that nothing is left: no position, margin or
/// request on Phoenix, no record of the autopilot's, an obligation closed or empty, no token
/// account, and the account at its rent.
pub(crate) fn everything(ballast: &mut Ballast) -> Exit {
    let mut exit = Exit::default();
    settle(ballast, &mut exit);
    uncross(ballast);
    wait_out_cooldown(&mut ballast.fork);
    positions(ballast, &mut exit);
    if withdrawable(ballast) > 0
        && let Some(requested) = margin(ballast, &mut exit)
    {
        claim(ballast, &mut exit, requested);
    }
    let obligation = ballast.places.get("obligation").unwrap();
    let owed = debt(ballast);
    if owed > 0 {
        let owner = ballast.owner.pubkey();
        let held = owners(ballast, &USDC_MINT);
        ballast
            .fork
            .set_token_balance(&owner, &address(&USDC_MINT), held + owed + OWN_USDC)
            .unwrap();
        repay(ballast, &mut exit);
    }
    if ballast.fork.account(&obligation).is_some() && deposited(ballast) {
        collateral(ballast, &mut exit);
    }
    tokens(ballast, &mut exit);

    let trader = ballast.trader();
    for symbol in SYMBOLS {
        assert_eq!(
            ballast.fork.phoenix().position(&trader, symbol).unwrap(),
            0,
            "{symbol}"
        );
    }
    assert_eq!(ballast.fork.phoenix().collateral(&trader).unwrap(), 0);
    assert_eq!(
        ballast.fork.phoenix().queued_withdrawal(&trader).unwrap(),
        None
    );
    assert_eq!(ballast.state().withdrawal.get(), None);
    if ballast.fork.account(&obligation).is_some() {
        assert!(!deposited(ballast), "collateral left on Kamino");
        assert_eq!(debt(ballast), 0);
    }
    for mint in mints(ballast) {
        let account = ballast.token_account(&mint);
        assert!(ballast.fork.account(&account).is_none(), "{account}");
    }
    assert_eq!(ballast.lamports(&ballast.account), rent(ballast));
    exit
}

/// Whether the account's obligation holds collateral.
fn deposited(ballast: &mut Ballast) -> bool {
    let address = ballast.places.get("obligation").unwrap();
    let obligation = ballast.fork.kamino().obligation(address).unwrap();
    ballast
        .fork
        .kamino()
        .health(&obligation)
        .unwrap()
        .collateral_value_sf
        > 0
}

/// The withdrawals in flight, settled before the exit: the account's token accounts created
/// again if the owner closed them; Phoenix's budget refilled and a queued request cranked, so
/// that Phoenix pays it; the autopilot's record finished by a keeper, with the payout or, if
/// the owner claimed it first, after the window; and what Phoenix paid in its USDC claimed.
fn settle(ballast: &mut Ballast, exit: &mut Exit) {
    let owner = ballast.owner.pubkey();
    let created = mints(ballast)
        .iter()
        .map(|mint| {
            (
                "create_idempotent",
                ballast.create_token_account(&owner, mint),
            )
        })
        .collect();
    exit.send(ballast, created);
    fill_withdraw_budget(ballast);
    let trader = ballast.trader();
    if ballast
        .fork
        .phoenix()
        .queued_withdrawal(&trader)
        .unwrap()
        .is_some()
    {
        let wrapped = ballast.token_account(&PHOENIX_USDC_MINT);
        let crank = ballast
            .fork
            .phoenix()
            .consume_withdraw_queue_instruction(&trader, wrapped)
            .unwrap();
        exit.send(ballast, vec![("crank", crank)]);
        assert_eq!(
            ballast.fork.phoenix().queued_withdrawal(&trader).unwrap(),
            None
        );
    }
    let keeper = keeper();
    let payout = Places::new()
        .with("payout_account", ballast.token_account(&PHOENIX_USDC_MINT))
        .with("caller", keeper.pubkey());
    // A finish with the payout clears the record. One without notes the payout missed, and
    // once the window since has passed, the next clears it; until then a finish without the
    // payout is refused, so the exit waits the window out first if the payout was missed
    // before, by its own finish or anyone's.
    for _ in 0..2 {
        let Some(record) = ballast.state().withdrawal.get() else {
            break;
        };
        if record.unpaid_since.is_some() {
            exit.wait(ballast, PAYOUT_WINDOW_SLOTS + 1);
        }
        let finish = ballast.instruction(Tag::FinishWithdrawal, &payout, &[]);
        ballast
            .send_keepers(&keeper, Tag::FinishWithdrawal.name(), vec![finish])
            .unwrap();
    }
    assert_eq!(ballast.state().withdrawal.get(), None);
    if ballast.balance(&PHOENIX_USDC_MINT) > 0 {
        let claim = ballast.instruction(Tag::ClaimMargin, &Places::new(), &[]);
        exit.send(ballast, vec![("claim_margin", claim)]);
    }
}

/// The transactions of an exit Phoenix pays at once.
const AT_ONCE: [&[&str]; 5] = [
    &["reduce_position", "reduce_position", "reduce_position"],
    &["withdraw_margin"],
    &["top-up", "repay"],
    &["withdraw_collateral"],
    &[
        "create_idempotent",
        "withdraw_tokens",
        "create_idempotent",
        "withdraw_tokens",
        "close_token_account",
        "close_token_account",
        "close_token_account",
        "withdraw_lamports",
    ],
];

/// [`AT_ONCE`] as the exit records it.
fn at_once() -> Vec<Vec<&'static str>> {
    AT_ONCE.iter().map(|names| names.to_vec()).collect()
}

/// Shorts on three markets, debt near the borrow cap and Phoenix's budget there: the whole
/// exit in five transactions, the three reductions together in the first, with nothing to
/// wait for.
///
/// Threat: T-60.
#[test]
#[ignore = "needs the mainnet snapshot and the SBF build: make fork-test"]
fn with_phoenix_paying_at_once_the_exit_takes_five_transactions() {
    let mut ballast = account("exit: at once");
    fill_withdraw_budget(&mut ballast);
    let jlp_before = owners_jlp(&ballast);
    let mut exit = Exit::default();

    positions(&mut ballast, &mut exit);
    assert_eq!(margin(&mut ballast, &mut exit), None);
    debt_collateral_and_tokens(&mut ballast, &mut exit);

    exit.print("Phoenix paying at once");
    assert_eq!(exit.names(), at_once());
    assert_eq!(exit.waited, 0);
    nothing_is_left(&mut ballast, jlp_before);
}

/// The same with Phoenix's budget spent when the margin is withdrawn: the request waits in
/// Phoenix's queue for as many slots as the budget takes to refill to it and its fee, then the
/// crank and `claim_margin` go together, one transaction more.
///
/// Threat: T-60, T-42.
#[test]
#[ignore = "needs the mainnet snapshot and the SBF build: make fork-test"]
fn a_queued_margin_adds_one_transaction_and_waits_at_phoenixs_pace() {
    let mut ballast = account("exit: queued");
    let jlp_before = owners_jlp(&ballast);
    let mut exit = Exit::default();

    positions(&mut ballast, &mut exit);
    ballast.fork.phoenix().set_withdraw_budget(0).unwrap();
    let requested = margin(&mut ballast, &mut exit).unwrap();
    claim(&mut ballast, &mut exit, requested);
    debt_collateral_and_tokens(&mut ballast, &mut exit);

    exit.print("Phoenix's budget spent");
    let limits = ballast.fork.phoenix().withdrawal_limits().unwrap();
    let pace = (requested + limits.enqueueing_fee).div_ceil(limits.replenish_per_slot) + 1;
    assert_eq!(exit.waited, pace);
    let mut expected = at_once();
    expected.insert(2, vec!["crank", "claim_margin"]);
    assert_eq!(exit.names(), expected);
    nothing_is_left(&mut ballast, jlp_before);
}

/// After a crash of 30%, the same five transactions. The shorts' profit comes back with the
/// margin, so the owner tops up less than the debt less the margin the account put on
/// Phoenix.
///
/// Threat: T-60.
#[test]
#[ignore = "needs the mainnet snapshot and the SBF build: make fork-test"]
fn after_a_crash_the_hedges_profit_pays_part_of_the_debt() {
    let mut ballast = account("exit: crash");
    fill_withdraw_budget(&mut ballast);
    crash(&mut ballast);
    uncross(&mut ballast);
    let jlp_before = owners_jlp(&ballast);
    let mut exit = Exit::default();

    positions(&mut ballast, &mut exit);
    let returned = withdrawable(&mut ballast);
    assert_eq!(margin(&mut ballast, &mut exit), None);
    let top_up = debt_collateral_and_tokens(&mut ballast, &mut exit);

    exit.print("after a crash");
    println!(
        "the margin came back as {} USDC; the owner topped up {} USDC",
        returned / TOKEN,
        top_up / TOKEN
    );
    assert_eq!(exit.names(), at_once());
    assert!(returned > AT_THE_CAP.margin, "{returned}");
    assert!(top_up < AT_THE_CAP.debt - AT_THE_CAP.margin, "{top_up}");
    nothing_is_left(&mut ballast, jlp_before);
}

/// An account of another owner's with margin and no positions, whose request goes ahead.
const AHEAD: Plan = Plan {
    debt: 5_000 * TOKEN,
    margin: 5_000 * TOKEN,
    shorts: &[],
};

/// Another trader's request sits at the head of Phoenix's queue. With budget enough for both,
/// the crank for this account's request lands and pays nothing: Phoenix pays only the head,
/// and the head is not this trader's. Once anyone cranks the request ahead, this one is paid,
/// and the exit goes on.
///
/// Threat: T-60, T-42.
#[test]
#[ignore = "needs the mainnet snapshot and the SBF build: make fork-test"]
fn a_request_ahead_holds_the_margin_until_it_is_cranked() {
    let mut ballast = account("exit: behind");
    let mut other = ballast.beside("exit: ahead", &settings());
    ballast.acting_as(&mut other, |account| follow(account, &AHEAD));
    ballast.fork.phoenix().set_withdraw_budget(0).unwrap();
    let ahead = AHEAD.margin * 4 / 5;
    let theirs = ballast.acting_as(&mut other, |account| {
        account
            .send(Tag::WithdrawMargin, &Places::new(), &amount(ahead))
            .unwrap();
        account.trader()
    });
    let jlp_before = owners_jlp(&ballast);
    let mut exit = Exit::default();
    positions(&mut ballast, &mut exit);
    let requested = margin(&mut ballast, &mut exit).unwrap();

    let limits = ballast.fork.phoenix().withdrawal_limits().unwrap();
    let both = ahead + requested + 2 * limits.enqueueing_fee;
    exit.wait(&mut ballast, both.div_ceil(limits.replenish_per_slot) + 1);
    let ours = ballast.trader();
    let receipt = ballast
        .fork
        .phoenix()
        .consume_withdraw_queue(&ours)
        .unwrap();
    assert!(
        receipt.logs.iter().any(|log| log.contains(NOT_AT_THE_HEAD)),
        "{:#?}",
        receipt.logs
    );
    let queued = |ballast: &mut Ballast| {
        (
            ballast.fork.phoenix().queued_withdrawal(&ours).unwrap(),
            ballast.fork.phoenix().queued_withdrawal(&theirs).unwrap(),
        )
    };
    assert_eq!(queued(&mut ballast), (Some(requested), Some(ahead)));

    // Anyone's crank of the request ahead: paid, and this account's is at the head.
    ballast
        .fork
        .phoenix()
        .consume_withdraw_queue(&theirs)
        .unwrap();
    assert_eq!(queued(&mut ballast), (Some(requested), None));
    claim(&mut ballast, &mut exit, requested);
    debt_collateral_and_tokens(&mut ballast, &mut exit);

    exit.print("behind another request");
    assert_eq!(exit.sent.len(), AT_ONCE.len() + 1);
    nothing_is_left(&mut ballast, jlp_before);
}

/// Phoenix's risk authority freezes the trader before the exit. Its reductions fill, since
/// they only reduce risk, but its margin cannot leave (`TraderCapabilityDenied`). The rest of
/// the exit does not need it: the owner's USDC repays the whole debt, and the collateral, the
/// tokens and the lamports leave in three transactions. The margin waits for Phoenix.
///
/// Threat: T-60, T-41.
#[test]
#[ignore = "needs the mainnet snapshot and the SBF build: make fork-test"]
fn a_frozen_trader_keeps_the_margin_and_lets_the_collateral_out() {
    let mut ballast = account("exit: frozen");
    fill_withdraw_budget(&mut ballast);
    let trader = ballast.trader();
    ballast
        .fork
        .phoenix()
        .set_capabilities(&trader, TraderCapabilityFlags::frozen())
        .unwrap();
    let jlp_before = owners_jlp(&ballast);
    let mut exit = Exit::default();

    positions(&mut ballast, &mut exit);
    let held = ballast.fork.phoenix().collateral(&trader).unwrap();
    let all = withdrawable(&mut ballast);
    let (error, logs) = refused(ballast.send(Tag::WithdrawMargin, &Places::new(), &amount(all)));
    assert_eq!(error, CAPABILITY_DENIED, "{logs:#?}");

    // The owner brings the USDC the margin would have repaid.
    let owner = ballast.owner.pubkey();
    let wallet = owners(&ballast, &USDC_MINT);
    ballast
        .fork
        .set_token_balance(&owner, &address(&USDC_MINT), wallet + held.unsigned_abs())
        .unwrap();
    debt_collateral_and_tokens(&mut ballast, &mut exit);

    exit.print("a frozen trader");
    let mut expected = at_once();
    expected.remove(1);
    assert_eq!(exit.names(), expected);
    kamino_and_the_account_are_empty(&ballast, jlp_before);
    assert_eq!(ballast.fork.phoenix().collateral(&trader).unwrap(), held);
}

/// The bound on a wait in Phoenix's queue: a run in which every trader asks for all of
/// Phoenix's vault at once. Its budget pays the first of it at once and the rest at its pace,
/// so the queue drains in the hours that pace takes, shorter than the shortest time lock ADR
/// 0014 allows. Read from the snapshot: a fresh one whose vault or pace breaks the bound fails
/// here.
///
/// Threat: T-60.
#[test]
#[ignore = "needs the mainnet snapshot and the SBF build: make fork-test"]
fn a_run_on_phoenix_drains_its_vault_inside_the_shortest_time_lock() {
    let mut fork = crate::deployed();
    let limits = fork.phoenix().withdrawal_limits().unwrap();
    let vault = fork
        .token_amount(&fork.address("phoenix.global_vault").unwrap())
        .unwrap();
    assert!(limits.replenish_per_slot > 0, "{limits:?}");
    let slots = vault
        .saturating_sub(limits.max_budget)
        .div_ceil(limits.replenish_per_slot);
    let hours = tenths(slots, 3_600_000, "hours");
    println!(
        "Phoenix's vault holds {} USDC; its budget pays {} USDC at once and {} USDC a slot, \
         so the whole vault leaves in {slots} slots, {hours}",
        vault / TOKEN,
        limits.max_budget / TOKEN,
        limits.replenish_per_slot / TOKEN,
    );
    assert!(
        slots * SLOT_MILLIS < SHORTEST_TIME_LOCK_HOURS * 3_600_000,
        "{hours}"
    );
}
