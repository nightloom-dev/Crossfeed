//! What the autopilot's permissionless instructions share (ADR 0009): the remedies, whose
//! precondition is the rule, run in the instruction on what it reads; and `finish_withdrawal`,
//! the second step of a withdrawal a remedy asked for.
//!
//! A remedy's accounts, each listed once, at its first place ([`crate::instruction::merge`]):
//! 1. the caller, signing ([`CALLER`]), and the account ([`ACCOUNT`]);
//! 2. the lending venue's accounts for the decision, in a row ([`LENDING`]): among them the
//!    instructions sysvar the composition guard reads;
//! 3. its action's lending accounts, if any;
//! 4. the trading venue's accounts for the decision, in a row ([`TRADING`]);
//! 5. its action's trading accounts;
//! 6. the event accounts ([`EVENTS`]).
//!
//! The account's USDC token account is one account for both venues ([`USDC_ACCOUNT`]): what a
//! borrow pays into is what a deposit takes from, and what an unwrap pays into is what a
//! repayment takes from. It, and the account's token account of Phoenix's wrapped USDC, must
//! be the account's associated token accounts.
//!
//! [`Frame::new`] checks what every one of them starts and ends with: the caller, the account,
//! the event accounts, and the token accounts that must be the account's associated ones.
//! [`Autopilot::begin`] then runs the steps every remedy shares, in this order:
//! 1. checks both venues' accounts for the decision;
//! 2. the composition guard ([`guard::check`]): the remedy runs at the top level, among only
//!    what a keeper needs;
//! 3. refuses unless the mode in force is `Protect` ([`BallastError::AutopilotOff`]);
//! 4. reads both venues' health for a decision, in base units of USDC, and the account's
//!    positions on the trading venue, and runs `decide()` on the health with the settings in
//!    force.
//!
//! The remedy then refuses unless the rule's action is its own ([`refusal`]), and refuses while
//! a withdrawal is pending if it may not run then ([`Autopilot::require_no_withdrawal`]). It
//! acts with the amount or the fraction the rule gave: its action's accounts are checked as it
//! runs, before anything is sent to them, since the decision before only refreshed and read. It
//! reads again what it touched, checks what follows, and emits [`Protected`]
//! ([`Autopilot::emit`]).
//!
//! The settings' amounts, the return threshold among them, count in base units of USDC, as the
//! health does.
//!
//! Not an instruction: the handlers share it.

use ballast_math::{Action, LendingHealth, Mode, Portfolio, Settings, TradingHealth, Usd, decide};
use pinocchio::ProgramResult;
use pinocchio::account_info::{AccountInfo, Ref, RefMut};
use pinocchio::program_error::ProgramError;
use pinocchio::pubkey::Pubkey;

use crate::checked::{Ballast, Emitter, Signer};
use crate::clock::Now;
use crate::env::Env;
use crate::error::BallastError;
use crate::events::{self, DecisionHealth, Event, Protected, Protection};
use crate::guard;
use crate::instruction::{AccountSpec, Tag, in_a_row, place_of, replaced};
use crate::state::{BallastAccount, PendingWithdrawal};
use crate::token;
use crate::venues::kamino::accounts::Debt;
use crate::venues::phoenix::accounts::USDC_MINT_ACCOUNT;
use crate::venues::{kamino, lending, phoenix, trading};

/// The caller: anyone, signing. It pays the transaction's fee, and nothing leaves the account
/// to it: no keeper is paid in this version (ADR 0009).
pub const CALLER: AccountSpec =
    AccountSpec::new("caller", "whoever sends the instruction: anyone, a keeper").signer();

/// The account the autopilot protects. Writable: the instruction counts its event in it, and
/// records or clears a withdrawal.
pub const ACCOUNT: AccountSpec =
    AccountSpec::new("account", "the Ballast account the autopilot protects").writable();

/// The account's USDC token account, one for both venues.
pub const USDC_ACCOUNT: AccountSpec = AccountSpec::new(
    "usdc_account",
    "the account's associated token account of USDC, one for both venues",
)
.writable();

/// The account's token account of Phoenix's wrapped USDC, as a remedy takes it: its associated
/// one. A remedy's trading groups take it under this description ([`replaced`]).
pub const PHOENIX_USDC_ACCOUNT: AccountSpec = AccountSpec::new(
    "phoenix_usdc_account",
    "the account's associated token account of Phoenix's wrapped USDC",
)
.writable();

/// The lending venue's accounts for the decision: Kamino's programs and refresh group.
pub const LENDING: [AccountSpec; kamino::protect::ACCOUNTS.len()] = kamino::protect::ACCOUNTS;

/// The lending venue's accounts of a borrow or a repayment: Kamino's [`Debt`] group, its token
/// account the account's USDC token account ([`USDC_ACCOUNT`]), and the debt token's mint the
/// USDC mint as Phoenix's groups pin it. Kamino still checks both against the debt reserve:
/// the reserve must lend the USDC Phoenix takes.
pub const DEBT: [AccountSpec; Debt::LEN] = replaced(
    &replaced(&Debt::ACCOUNTS, "debt_token_account", USDC_ACCOUNT),
    "debt_liquidity_mint",
    USDC_MINT_ACCOUNT,
);

/// The trading venue's accounts for the decision: Hawkeye's views and Phoenix's withdraw queue.
pub const TRADING: [AccountSpec; phoenix::protect::ACCOUNTS.len()] = phoenix::protect::ACCOUNTS;

/// The accounts every permissionless instruction of the autopilot ends with.
pub const EVENTS: [AccountSpec; 2] = [events::AUTHORITY_ACCOUNT, events::PROGRAM_ACCOUNT];

/// The length of `list`, the accounts of a permissionless instruction of the autopilot.
///
/// # Panics
/// While compiling, unless `list` starts with [`CALLER`] and [`ACCOUNT`] and ends with
/// [`EVENTS`], as [`Frame::new`] reads them.
#[must_use]
#[allow(
    clippy::arithmetic_side_effects,
    reason = "evaluated while compiling: an overflow fails the build"
)]
pub const fn framed(list: &[AccountSpec]) -> usize {
    assert!(
        in_a_row(list, &[CALLER, ACCOUNT]) == 0,
        "the autopilot's accounts start with the caller and the account"
    );
    assert!(
        in_a_row(list, &EVENTS) + EVENTS.len() == list.len(),
        "the autopilot's accounts end with the event accounts"
    );
    list.len()
}

/// The accounts every permissionless instruction of the autopilot starts and ends with, as
/// [`Frame::new`] checked them.
pub struct Frame<'a> {
    tag: Tag,
    caller: Signer<'a>,
    account: Ballast<'a>,
    emitter: Emitter<'a>,
}

impl<'a> Frame<'a> {
    /// Checks `accounts`, `len` of them, for the instruction `tag`: the caller signing, the
    /// account writable, the event accounts, and the token accounts at `token_accounts` the
    /// account's associated ones.
    ///
    /// # Errors
    /// - [`BallastError::WrongAccountCount`] unless there are `len` accounts;
    /// - [`BallastError::MissingSignature`] for the caller; an error of [`Ballast::writable`]
    ///   for the account, or of [`Emitter::new`];
    /// - an error of [`token::require_associated`] for a token account.
    pub fn new(
        tag: Tag,
        accounts: &'a [AccountInfo],
        len: usize,
        token_accounts: &[Option<usize>],
        env: &impl Env,
    ) -> Result<Self, ProgramError> {
        if accounts.len() != len {
            return Err(BallastError::WrongAccountCount.into());
        }
        let ([caller, account], _) = accounts
            .split_first_chunk::<2>()
            .ok_or(BallastError::WrongAccountCount)?;
        let (_, [authority, program]) = accounts
            .split_last_chunk::<2>()
            .ok_or(BallastError::WrongAccountCount)?;
        let caller = Signer::new(caller)?;
        let account = Ballast::writable(account)?;
        let emitter = Emitter::new(authority, program)?;
        for place in token_accounts.iter().flatten() {
            let info = accounts
                .get(*place)
                .ok_or(BallastError::WrongAccountCount)?;
            token::require_associated(info, account.key(), env)?;
        }
        Ok(Self {
            tag,
            caller,
            account,
            emitter,
        })
    }

    /// The account, as the venues take it: the owner of their accounts.
    #[must_use]
    pub fn account(&self) -> &'a AccountInfo {
        self.account.info()
    }

    /// The account's address.
    #[must_use]
    pub fn key(&self) -> &'a Pubkey {
        self.account.key()
    }

    /// The caller's address.
    #[must_use]
    pub fn caller(&self) -> &'a Pubkey {
        self.caller.key()
    }

    /// The instruction running.
    #[must_use]
    pub const fn tag(&self) -> Tag {
        self.tag
    }

    /// The account's state, to read.
    ///
    /// # Errors
    /// An error of [`Ballast::read`].
    pub fn read(&self) -> Result<Ref<'a, BallastAccount>, ProgramError> {
        self.account.read()
    }

    /// The account's state, to change.
    ///
    /// # Errors
    /// An error of [`Ballast::write`].
    pub fn write(&self) -> Result<RefMut<'a, BallastAccount>, ProgramError> {
        self.account.write()
    }

    /// Counts an event in the account and emits the one `event` makes of its sequence number.
    /// The instruction's last steps: its events follow every check.
    ///
    /// # Errors
    /// [`BallastError::MathOverflow`] after `u64::MAX` events; a borrow error; the event
    /// call's error.
    pub fn emit<E: Event>(&self, event: impl FnOnce(u64) -> E, env: &impl Env) -> ProgramResult {
        let seq = self.account.write()?.next_event_seq()?;
        self.emitter.emit(&event(seq), env)
    }
}

/// Where a remedy's accounts put what [`Autopilot::begin`] checks.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Layout {
    /// How many accounts the remedy takes.
    len: usize,
    /// Where [`LENDING`] starts.
    lending: usize,
    /// Where [`TRADING`] starts.
    trading: usize,
    /// Where the token accounts are that must be the account's associated ones, if the remedy
    /// takes them: [`USDC_ACCOUNT`], then Phoenix's wrapped USDC.
    token_accounts: [Option<usize>; 2],
}

impl Layout {
    /// The layout of `list`, a remedy's accounts.
    ///
    /// # Panics
    /// While compiling, unless `list` starts with [`CALLER`] and [`ACCOUNT`], ends with
    /// [`EVENTS`] ([`framed`]), and holds [`LENDING`] and [`TRADING`] each in a row.
    #[must_use]
    pub const fn of(list: &[AccountSpec]) -> Self {
        Self {
            len: framed(list),
            lending: in_a_row(list, &LENDING),
            trading: in_a_row(list, &TRADING),
            token_accounts: [
                place_of(list, USDC_ACCOUNT.name),
                place_of(list, PHOENIX_USDC_ACCOUNT.name),
            ],
        }
    }
}

/// A remedy's accounts as [`Autopilot::begin`] checked them, and the decision it read.
pub struct Autopilot<'a> {
    /// The caller, the account and the event accounts.
    pub frame: Frame<'a>,
    /// Whether the account records a withdrawal of the autopilot's not finished.
    recorded: bool,
    /// The lending venue as the decision read it: refreshed, for the action to run on.
    pub lending: lending::Session<'a>,
    /// The trading venue as the decision read it.
    pub trading: trading::Session<'a>,
    /// What the trading venue holds in its queue for the account, whoever asked.
    pub queued: trading::QueuedWithdrawals,
    /// The account's positions on the trading venue, as the decision read them.
    pub positions: trading::Positions,
    /// The settings in force.
    pub settings: Settings,
    /// When the remedy runs.
    pub now: Now,
    /// Both venues' health as the decision read it, in base units of USDC.
    pub before: Portfolio,
    /// What the rule returned on it.
    pub action: Action,
}

impl<'a> Autopilot<'a> {
    /// Runs the steps every remedy shares (see the module) for the remedy `tag`, with
    /// `accounts` laid out as `layout`.
    ///
    /// # Errors
    /// - an error of [`Frame::new`];
    /// - an error of [`lending::Venue::of`] or [`trading::Venue::of`], or of either venue's
    ///   session: a venue not open, or an account it refuses;
    /// - an error of [`guard::check`];
    /// - [`BallastError::AutopilotOff`] unless the mode in force is `Protect`;
    /// - an error of either venue's health for a decision, or of `decide()`.
    pub fn begin(
        tag: Tag,
        accounts: &'a [AccountInfo],
        layout: &Layout,
        env: &impl Env,
    ) -> Result<Self, ProgramError> {
        let frame = Frame::new(tag, accounts, layout.len, &layout.token_accounts, env)?;
        // Copied out, so that no borrow of the account is held while the venues run.
        let (settings, lending_venue, trading_venue, recorded) = {
            let state = frame.read()?;
            (
                state.settings.settings()?,
                lending::Venue::of(&state)?,
                trading::Venue::of(&state)?,
                state.withdrawal.get().is_some(),
            )
        };
        let lending = lending_venue.session(group(accounts, layout.lending, LENDING.len())?)?;
        let trading = trading_venue.session(
            frame.account(),
            group(accounts, layout.trading, TRADING.len())?,
        )?;
        guard::check(lending.instructions_sysvar(), tag)?;
        if settings.mode != Mode::Protect {
            return Err(BallastError::AutopilotOff.into());
        }
        let now = env.now()?;
        let lending_health = lending.decision_health(now, &settings.lending)?;
        let reading = trading.read(env)?;
        let before = Portfolio {
            lending: lending_health,
            trading: reading.health,
        };
        let action = decide(&before, &settings).map_err(BallastError::from)?;
        Ok(Self {
            frame,
            recorded,
            lending,
            trading,
            queued: reading.queued,
            positions: reading.positions,
            settings,
            now,
            before,
            action,
        })
    }

    /// The account the remedy protects, as the venues take it: the owner of their accounts.
    #[must_use]
    pub fn account(&self) -> &'a AccountInfo {
        self.frame.account()
    }

    /// Checks that no withdrawal is pending: none of the autopilot's recorded, and none of
    /// anyone's in the trading venue's queue. A remedy that would move margin out, or free it
    /// to move out, refuses while one is (ADR 0009).
    ///
    /// # Errors
    /// [`BallastError::WithdrawalPending`] if one is.
    pub fn require_no_withdrawal(&self) -> Result<(), BallastError> {
        if self.recorded || self.queued.any() {
            return Err(BallastError::WithdrawalPending);
        }
        Ok(())
    }

    /// Records the withdrawal of `amount` the trading venue queued for the remedy, asked in
    /// the slot the remedy runs in: the second step, `finish_withdrawal`, repays with it.
    ///
    /// # Errors
    /// A borrow error.
    pub fn record_withdrawal(&self, amount: u64) -> ProgramResult {
        self.frame.write()?.withdrawal =
            PendingWithdrawal::asked(amount, self.now.slot, self.frame.tag() as u8);
        Ok(())
    }

    /// Counts the remedy's event in the account and emits [`Protected`]: what `done` records,
    /// with the decision's health before. The last step of the remedy.
    ///
    /// # Errors
    /// An error of [`Frame::emit`].
    pub fn emit(&self, done: &Done, env: &impl Env) -> ProgramResult {
        let protection = Protection {
            remedy: self.frame.tag() as u8,
            caller: *self.frame.caller(),
            amount: done.amount,
            fraction_bps: done.fraction_bps,
            queued: done.queued,
            before: decision_health(&self.before),
            after: decision_health(&done.after),
        };
        self.frame.emit(
            |seq| Protected::new(self.frame.key(), seq, self.now, &protection),
            env,
        )
    }
}

/// What a remedy did, for its event.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Done {
    /// In base units of USDC: deposited for a top-up, repaid for a withdrawal the trading
    /// venue paid at once, requested for one it queued; zero for a reduction.
    pub amount: u64,
    /// The share of every position a reduction closed, in basis points; zero otherwise.
    pub fraction_bps: u32,
    /// Whether the trading venue queued the withdrawal.
    pub queued: bool,
    /// Both venues' health after, read as the decision read it. A venue the action did not
    /// touch is not read again: its health after is its health before.
    pub after: Portfolio,
}

/// Why a remedy refuses `action`, the rule's, which is not its own:
/// [`BallastError::NotTriggered`] if the rule finds nothing to do,
/// [`BallastError::OtherRemedy`] if it finds anything else, an action no instruction runs
/// included.
#[must_use]
pub const fn refusal(action: &Action) -> BallastError {
    match action {
        Action::None => BallastError::NotTriggered,
        _ => BallastError::OtherRemedy,
    }
}

/// An amount of the rule's, in base units of USDC, as a token amount.
///
/// # Errors
/// [`BallastError::ZeroAmount`] for zero and [`BallastError::NegativeValue`] below it: the rule
/// returns neither for a remedy.
pub fn token_amount(amount: Usd) -> Result<u64, BallastError> {
    match u64::try_from(amount.micros()) {
        Ok(0) => Err(BallastError::ZeroAmount),
        Ok(amount) => Ok(amount),
        Err(_) => Err(BallastError::NegativeValue),
    }
}

/// Whether the trading venue is healthier `after` than `before`: equity over maintenance margin
/// rose. Without a requirement after, it is healthier if it holds any equity.
#[must_use]
pub fn trading_rose(before: &TradingHealth, after: &TradingHealth) -> bool {
    // Each product is of two i64s: it fits an i128.
    let ratio_after = i128::from(after.equity().micros())
        .saturating_mul(i128::from(before.maintenance().micros()));
    let ratio_before = i128::from(before.equity().micros())
        .saturating_mul(i128::from(after.maintenance().micros()));
    ratio_after > ratio_before
}

/// Whether the lending venue is healthier `after` than `before`: debt over liquidation debt
/// fell. No debt is below every ratio, and debt without liquidation room above every ratio.
#[must_use]
pub fn lending_fell(before: &LendingHealth, after: &LendingHealth) -> bool {
    if !after.debt().is_positive() {
        return before.debt().is_positive();
    }
    // Each product is of two i64s: it fits an i128.
    let ratio_after = i128::from(after.debt().micros())
        .saturating_mul(i128::from(before.liquidation_debt().micros()));
    let ratio_before = i128::from(before.debt().micros())
        .saturating_mul(i128::from(after.liquidation_debt().micros()));
    ratio_after < ratio_before
}

/// The event's record of `portfolio`.
fn decision_health(portfolio: &Portfolio) -> DecisionHealth {
    DecisionHealth::new(&portfolio.lending, &portfolio.trading)
}

/// The `len` accounts of `accounts` from `start`: a group the layout keeps in a row.
///
/// # Errors
/// [`BallastError::WrongAccountCount`] if `accounts` end before the group.
pub fn group(
    accounts: &[AccountInfo],
    start: usize,
    len: usize,
) -> Result<&[AccountInfo], BallastError> {
    start
        .checked_add(len)
        .and_then(|end| accounts.get(start..end))
        .ok_or(BallastError::WrongAccountCount)
}

/// The lending venue's health in a [`Portfolio`] whose trading venue the action did not touch.
#[must_use]
pub const fn with_lending(before: &Portfolio, lending: LendingHealth) -> Portfolio {
    Portfolio {
        lending,
        trading: before.trading,
    }
}

#[cfg(test)]
mod tests {
    use ballast_math::Bps;

    use super::*;

    fn usd(dollars: i64) -> Usd {
        Usd::from_micros(dollars.checked_mul(1_000_000).unwrap())
    }

    fn trading(equity: i64, maintenance: i64) -> TradingHealth {
        TradingHealth::new(
            usd(equity),
            usd(maintenance),
            usd(maintenance.checked_mul(2).unwrap()),
            usd(10_000),
            Usd::ZERO,
        )
        .unwrap()
    }

    #[test]
    fn a_remedy_refuses_nothing_to_do_and_every_other_action() {
        assert_eq!(refusal(&Action::None), BallastError::NotTriggered);
        for action in [
            Action::TopUpTrading { amount: usd(1) },
            Action::RepayLending { amount: usd(1) },
            Action::ReturnExcess { amount: usd(1) },
            Action::ReduceTrading {
                fraction: Bps::new(5_000),
            },
            Action::ReduceLending { collateral: usd(1) },
            Action::NoRemedy,
        ] {
            assert_eq!(refusal(&action), BallastError::OtherRemedy, "{action:?}");
        }
    }

    #[test]
    fn the_rules_amount_is_a_token_amount() {
        assert_eq!(token_amount(Usd::from_micros(1)), Ok(1));
        assert_eq!(
            token_amount(Usd::from_micros(i64::MAX)),
            Ok(i64::MAX.unsigned_abs())
        );
        assert_eq!(token_amount(Usd::ZERO), Err(BallastError::ZeroAmount));
        assert_eq!(
            token_amount(Usd::from_micros(-1)),
            Err(BallastError::NegativeValue)
        );
    }

    #[test]
    fn the_trading_venue_is_healthier_when_its_ratio_rises() {
        let before = trading(1_000, 500);
        assert!(trading_rose(&before, &trading(1_001, 500)));
        assert!(!trading_rose(&before, &before));
        assert!(!trading_rose(&before, &trading(999, 500)));
        // The ratio, not the equity: more equity against a larger requirement is not healthier.
        assert!(!trading_rose(&before, &trading(1_500, 1_000)));
        assert!(trading_rose(&before, &trading(1_500, 700)));
        // Without a requirement after, any equity is healthier; none is not.
        assert!(trading_rose(&before, &trading(1, 0)));
        assert!(!trading_rose(&before, &trading(0, 0)));
    }

    #[test]
    fn a_layout_finds_its_groups() {
        const LIST: [AccountSpec; 2 + LENDING.len() + TRADING.len() + 2] =
            crate::instruction::concat(&[&[CALLER, ACCOUNT], &LENDING, &TRADING, &EVENTS]);
        let layout = Layout::of(&LIST);
        assert_eq!(
            layout,
            Layout {
                len: LIST.len(),
                lending: 2,
                trading: 2 + LENDING.len(),
                token_accounts: [None, None],
            }
        );
    }

    #[test]
    #[should_panic(expected = "start with the caller and the account")]
    fn a_layout_starts_with_the_caller() {
        let _ = Layout::of(&[USDC_ACCOUNT, CALLER, ACCOUNT, EVENTS[0], EVENTS[1]]);
    }

    #[test]
    #[should_panic(expected = "end with the event accounts")]
    fn a_layout_ends_with_the_events() {
        let _ = Layout::of(&[CALLER, ACCOUNT, EVENTS[0], EVENTS[1], USDC_ACCOUNT]);
    }
}
