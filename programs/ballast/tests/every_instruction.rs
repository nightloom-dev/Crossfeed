//! The common attacks of the threat model (`docs/security/threat-model.md`, section 9.1), run
//! against every instruction from its list of accounts ([`Tag::accounts`]).
//!
//! Each instruction has a call that succeeds ([`valid`]), or, where the host cannot show a
//! venue's part, a call that passes every check before it: its [`Call::outcome`] says how it
//! ends. Each test breaks that call in one place at a time: an account that must sign does
//! not, an account the instruction changes is read-only, an account at a fixed address is
//! somewhere else, one account fills two places, an account is missing or extra, the arguments
//! have another length, the program runs under another address. Every such call is refused,
//! with another error than the call's own, before it changes anything, and emits nothing.
//!
//! A new instruction gets these tests by adding its successful call to [`valid`]: the match
//! there does not compile until it does.
//!
//! An account only a venue checks ([`AccountSpec::checked_by_venue`]) is passed on as given,
//! and the venue refuses a wrong one; the venue does not run on the host, so such a place is
//! left out of the attacks that only the venue would refuse.

mod common;

use std::collections::HashSet;

use ballast_math::{Mode, Settings};
use ballast_program::error::BallastError;
use ballast_program::instruction::{AccountSpec, Tag};
use ballast_program::instructions::autopilot as autopilot_accounts;
use ballast_program::instructions::owner::EVENTS;
use ballast_program::state::{BallastAccount, PendingSettings, SETTINGS_DELAY_SECONDS};
use ballast_program::venues::kamino::{self, JLP_MARKET, JLP_RESERVE, KaminoError, USDC_RESERVE};
use ballast_program::venues::phoenix::PhoenixError;
use ballast_program::venues::phoenix::accounts::{Ember, Market};
use ballast_program::venues::phoenix::address::{
    EMBER, ETERNAL, HAWKEYE, SPL_TOKEN, WITHDRAW_QUEUE,
};
use ballast_program::venues::phoenix::ops;
use common::autopilot;
use common::fixtures::{
    OTHER_PROGRAM, OWNER, STRANGER, address, amount, apply_settings, ballast,
    ballast_at_its_address, ballast_with, create_account, event_authority, nothing_at, order,
    owner, program, settings, state, system_program, token_program, update_settings,
    without_arguments,
};
use common::phoenix::MARKETS;
use common::{Account, Entry, NO_EVENTS, Outcome, TestEnv, run, run_as};
use pinocchio::program_error::ProgramError;

const NOW: i64 = 1_765_000_000;

/// A call of an instruction that succeeds.
struct Call {
    tag: Tag,
    accounts: Vec<Account>,
    data: Vec<u8>,
    now: i64,
    /// What Hawkeye's views return, in order, for an instruction that reads the trading
    /// venue's health.
    views: Vec<Vec<u8>>,
    /// How the call ends on the host: success, or the error where the host stops it after
    /// every check the program makes before a venue's part.
    outcome: Result<(), ProgramError>,
}

impl Call {
    /// The call's accounts as an instruction's list.
    fn entries(&self) -> Vec<Entry> {
        self.accounts.iter().cloned().map(Entry::from).collect()
    }

    /// Runs the call with `entries` and `data` instead of its own.
    fn run(&self, entries: &[Entry], data: &[u8]) -> Outcome {
        let env = TestEnv::at(self.now);
        common::phoenix::will_view(&env, &self.views);
        run(entries, data, &env)
    }

    /// Names the instruction and, for a message, the account at `index`.
    fn at(&self, index: usize) -> String {
        let account = self.specs().get(index).map_or("?", |spec| spec.name);
        format!("{} {account}", self.tag.name())
    }

    fn specs(&self) -> &'static [AccountSpec] {
        self.tag.accounts()
    }
}

/// Settings riskier than [`settings`]: a change to them waits for the delay.
fn riskier() -> Settings {
    Settings {
        mode: Mode::Off,
        ..settings()
    }
}

/// The account's state: the fixtures' settings in force, nothing pending, no venue.
fn fresh() -> BallastAccount {
    state(&settings(), PendingSettings::NONE)
}

/// `accounts` between the owner's and the event accounts, as an owner instruction takes them,
/// for the account in `state`; the owner writable if `paying`.
fn owner_call(paying: bool, state: &BallastAccount, accounts: Vec<Account>) -> Vec<Account> {
    let owner = if paying { owner().writable() } else { owner() };
    [
        vec![owner, ballast_with(state)],
        accounts,
        vec![event_authority(), program()],
    ]
    .concat()
}

/// An operation on the lending venue: Kamino's programs and refresh, then `group`.
fn lending_call(group: Vec<Account>) -> Vec<Account> {
    let venue = [common::kamino::programs(), common::kamino::refresh(), group].concat();
    owner_call(false, &common::kamino::opened(fresh()), venue)
}

/// An operation on the trading venue, which lists `specs`, on the first market.
fn trading_call(specs: &[AccountSpec]) -> Vec<Account> {
    let venue = common::phoenix::accounts(specs, &MARKETS[0]);
    owner_call(false, &common::phoenix::opened(fresh()), venue)
}

/// `accounts` of a withdrawal of `amount`, with Phoenix's queue holding the trader's request
/// for it, as Phoenix queues one: off-chain its withdrawal pays nothing, so the program reads
/// the queue.
fn queued(mut accounts: Vec<Account>, amount: u64) -> Vec<Account> {
    if let Some(queue) = accounts
        .iter_mut()
        .find(|account| account.key == WITHDRAW_QUEUE)
    {
        *queue = Account {
            writable: queue.writable,
            ..autopilot::withdraw_queue(&[autopilot::our_request(amount)])
        };
    }
    accounts
}

/// An instruction on the account's own funds, which its PDA signs for: the account at its
/// own address, then `accounts`; the owner writable if `paying`.
fn funds_call(paying: bool, accounts: Vec<Account>) -> Vec<Account> {
    let owner = if paying { owner().writable() } else { owner() };
    [
        vec![owner, ballast_at_its_address(&fresh())],
        accounts,
        vec![event_authority(), program()],
    ]
    .concat()
}

/// A mint of the token accounts in [`funds_call`]s.
const MINT: [u8; 32] = [0x6D; 32];

/// The account's token account of [`MINT`], holding `amount`.
fn own_tokens(amount: u64) -> Account {
    Account::token([0x61; 32], MINT, address(&OWNER, 0).0, amount)
}

/// A withdrawal of the account's tokens of [`MINT`] to the owner's token account of it.
fn token_withdrawal() -> Vec<Account> {
    let destination = Account::token([0x62; 32], MINT, OWNER, 0);
    funds_call(
        false,
        vec![own_tokens(1_000_000), destination, token_program()],
    )
}

/// The closing of the account's empty token account of [`MINT`].
fn token_account_closing() -> Vec<Account> {
    funds_call(true, vec![own_tokens(0), token_program()])
}

/// A call of `tag` that succeeds.
fn valid(tag: Tag) -> Call {
    let (accounts, data, now) = match tag {
        Tag::CreateAccount => (
            vec![
                owner().writable(),
                nothing_at(address(&OWNER, 0).0),
                system_program(),
                event_authority(),
                program(),
            ],
            create_account(0, &settings()),
            NOW,
        ),
        Tag::OpenKamino => (
            owner_call(
                true,
                &fresh(),
                [common::kamino::programs(), common::kamino::open()].concat(),
            ),
            without_arguments(tag),
            NOW,
        ),
        Tag::OpenPhoenix => (
            owner_call(false, &fresh(), common::phoenix::open(MARKETS.len())),
            without_arguments(tag),
            NOW,
        ),
        Tag::DepositCollateral | Tag::WithdrawCollateral => (
            lending_call(common::kamino::collateral()),
            amount(tag, 1_000_000),
            NOW,
        ),
        Tag::Borrow | Tag::Repay => (
            lending_call(common::kamino::debt()),
            amount(tag, 1_000_000),
            NOW,
        ),
        Tag::DepositMargin => (
            trading_call(&ops::DEPOSIT_MARGIN),
            amount(tag, 1_000_000),
            NOW,
        ),
        Tag::WithdrawMargin => (
            queued(trading_call(&ops::WITHDRAW_MARGIN), 1_000_000),
            amount(tag, 1_000_000),
            NOW,
        ),
        Tag::ClaimMargin => (trading_call(&Ember::ACCOUNTS), without_arguments(tag), NOW),
        Tag::PlaceOrder => (
            trading_call(&ops::PLACE_ORDER),
            order(tag, 0, 10, 16_800),
            NOW,
        ),
        Tag::ReducePosition => (
            trading_call(&Market::ACCOUNTS),
            order(tag, 1, 10, 16_000),
            NOW,
        ),
        Tag::CancelOrders => (trading_call(&Market::ACCOUNTS), without_arguments(tag), NOW),
        Tag::WithdrawTokens => (token_withdrawal(), amount(tag, 1_000_000), NOW),
        Tag::CloseTokenAccount => (token_account_closing(), without_arguments(tag), NOW),
        Tag::WithdrawLamports => (funds_call(true, Vec::new()), without_arguments(tag), NOW),
        Tag::UpdateSettings => (
            vec![owner(), ballast(&settings()), event_authority(), program()],
            update_settings(&riskier()),
            NOW,
        ),
        Tag::ApplySettings => {
            let pending = PendingSettings::scheduled((&riskier()).into(), NOW);
            (
                vec![
                    ballast_with(&state(&settings(), pending)),
                    event_authority(),
                    program(),
                ],
                apply_settings(),
                NOW + SETTINGS_DELAY_SECONDS,
            )
        }
        Tag::TopUpTrading
        | Tag::RepayLending
        | Tag::ReturnExcess
        | Tag::ReduceTrading
        | Tag::FinishWithdrawal => (autopilot_accounts(tag), without_arguments(tag), NOW),
    };
    Call {
        tag,
        accounts,
        data,
        now,
        views: views(tag),
        outcome: outcome(tag),
    }
}

/// The accounts of the autopilot's instruction `tag`, on what makes the rule name it, or, for
/// `finish_withdrawal`, with a payout to finish. A reduction's lending venue is at its borrow
/// cap: the trader below its minimum cannot be topped up.
fn autopilot_accounts(tag: Tag) -> Vec<Account> {
    let venues = match tag {
        Tag::RepayLending => autopilot::Venues::at(tag, autopilot::ABOVE_TRIGGER),
        Tag::ReduceTrading => autopilot::Venues::at(tag, autopilot::AT_CAP),
        Tag::FinishWithdrawal => {
            autopilot::Venues::finishing(autopilot::our_withdrawal(), autopilot::REPAID)
        }
        _ => autopilot::Venues::healthy(tag),
    };
    autopilot::accounts(tag, &venues)
}

/// What Hawkeye's views return in the call of `tag`, in the order it reads them.
fn views(tag: Tag) -> Vec<Vec<u8>> {
    match tag {
        // A trader with $10,000 and nothing at risk: the envelope holds after any order or
        // withdrawal of these calls.
        Tag::WithdrawMargin | Tag::PlaceOrder => {
            common::phoenix::views(&common::phoenix::margin(10_000, 0, 0), &[])
        }
        // A trader below its minimum, then healthier after the top-up.
        Tag::TopUpTrading => [autopilot::views(1_000, 200), autopilot::views(1_800, 200)].concat(),
        // Margin free to repay with, or above the maximum: read for the decision only, since
        // the withdrawal stops the call on the host.
        Tag::RepayLending => autopilot::views(autopilot::FREE.0, autopilot::FREE.1),
        Tag::ReturnExcess => autopilot::views(autopilot::ABOVE_MAX.0, autopilot::ABOVE_MAX.1),
        // A hedge below its minimum with nothing to borrow, the markets' prices, and the hedge
        // reduced.
        Tag::ReduceTrading => autopilot::reduction_views(&autopilot::HEDGED, &autopilot::REDUCED),
        _ => Vec::new(),
    }
}

/// How the call of `tag` ends on the host.
fn outcome(tag: Tag) -> Result<(), ProgramError> {
    match tag {
        // Off-chain Phoenix's withdrawal does nothing, so it reads as queued, and the queue
        // does not hold the request (T-42).
        Tag::RepayLending | Tag::ReturnExcess => Err(PhoenixError::WithdrawalNotQueued.into()),
        _ => Ok(()),
    }
}

/// Every instruction's successful call.
fn every_call() -> impl Iterator<Item = Call> {
    Tag::ALL.iter().map(|&tag| valid(tag))
}

/// The accounts an instruction gets for `entries`, a duplicate being the account it repeats;
/// `None` if a duplicate repeats no earlier entry.
fn resolved(entries: &[Entry]) -> Option<Vec<Account>> {
    let mut accounts: Vec<Account> = Vec::new();
    for entry in entries {
        let account = match entry {
            Entry::Account(account) => account.clone(),
            Entry::Duplicate(index) => accounts.get(usize::from(*index))?.clone(),
        };
        accounts.push(account);
    }
    Some(accounts)
}

/// Asserts that `call` with `entries` and `data` is refused with `error`, or with any error
/// but the one the call ends with if `error` is `None`, before it changes anything, and emits
/// nothing.
fn assert_refused(
    call: &Call,
    entries: &[Entry],
    data: &[u8],
    error: Option<ProgramError>,
    what: &str,
) {
    let outcome = call.run(entries, data);
    if let Some(error) = error {
        assert_eq!(outcome.result, Err(error), "{what}");
    } else {
        assert!(outcome.result.is_err(), "{what}: not refused");
        assert_ne!(
            outcome.result, call.outcome,
            "{what}: refused only where the call ends"
        );
    }
    assert_eq!(Some(outcome.accounts), resolved(entries), "{what}: changed");
    assert_eq!(outcome.events, NO_EVENTS, "{what}: emitted");
}

/// The error `tag` refuses the account of `spec` with when it is at another address than the
/// spec's: the venue adapter's for the venue's accounts, the program's for its own.
fn wrong_address(tag: Tag, spec: &AccountSpec) -> ProgramError {
    let autopilot = matches!(
        tag,
        Tag::TopUpTrading
            | Tag::RepayLending
            | Tag::ReturnExcess
            | Tag::ReduceTrading
            | Tag::FinishWithdrawal
    );
    let kamino = autopilot
        || matches!(
            tag,
            Tag::OpenKamino
                | Tag::DepositCollateral
                | Tag::WithdrawCollateral
                | Tag::Borrow
                | Tag::Repay
        );
    let kamino_open = kamino && kamino::accounts::Open::ACCOUNTS.contains(spec);
    let kamino_programs = kamino && kamino::accounts::Programs::ACCOUNTS.contains(spec);
    // The autopilot checks the lending venue's accounts of its borrow or its repayment before
    // the trading venue's: the USDC mint both venues take is the debt reserve's to refuse.
    let kamino_debt = autopilot && autopilot_accounts::DEBT.contains(spec);
    let phoenix = (autopilot
        || matches!(
            tag,
            Tag::DepositMargin
                | Tag::WithdrawMargin
                | Tag::ClaimMargin
                | Tag::PlaceOrder
                | Tag::ReducePosition
                | Tag::CancelOrders
        ))
        && !EVENTS.contains(spec);
    // Phoenix's groups, Kamino's and the token instructions all name SPL Token: the
    // instruction tells whose it is.
    match spec.address {
        Some(_) if kamino_programs => KaminoError::WrongProgram.into(),
        Some(_) if kamino_debt => KaminoError::WrongReserveAccount.into(),
        Some(EMBER | ETERNAL | HAWKEYE | SPL_TOKEN) if phoenix => PhoenixError::WrongProgram.into(),
        Some(_) if phoenix => PhoenixError::WrongExchangeAccount.into(),
        Some(JLP_MARKET) if kamino_open => KaminoError::WrongLendingMarket.into(),
        Some(JLP_RESERVE | USDC_RESERVE) if kamino_open => KaminoError::WrongReserve.into(),
        Some(_) if kamino_open => KaminoError::WrongProgram.into(),
        _ => BallastError::WrongAddress.into(),
    }
}

/// The calls themselves: they pass every account as its entry says, each account once, and end
/// as they say. One the host stops before a venue's part changes nothing and emits nothing.
#[test]
fn every_valid_call_ends_as_it_says_and_follows_its_list_of_accounts() {
    for call in every_call() {
        assert_eq!(
            call.accounts.len(),
            call.specs().len(),
            "{}",
            call.tag.name()
        );
        // Each account in one place only, so that the attacks below put one account in two.
        let keys: HashSet<_> = call.accounts.iter().map(|account| account.key).collect();
        assert_eq!(keys.len(), call.accounts.len(), "{}", call.tag.name());
        for (index, (account, spec)) in call.accounts.iter().zip(call.specs()).enumerate() {
            let what = call.at(index);
            assert_eq!(account.signer, spec.signer, "{what}: signer");
            assert_eq!(account.writable, spec.writable, "{what}: writable");
            if let Some(address) = spec.address {
                assert_eq!(account.key, address, "{what}: address");
            }
        }
        let outcome = call.run(&call.entries(), &call.data);
        assert_eq!(outcome.result, call.outcome, "{}", call.tag.name());
        if call.outcome.is_err() {
            assert_eq!(
                Some(outcome.accounts),
                resolved(&call.entries()),
                "{}",
                call.tag.name()
            );
            assert_eq!(outcome.events, NO_EVENTS, "{}", call.tag.name());
        }
    }
}

/// Threat: T-09.
#[test]
fn each_account_that_signs_must_sign() {
    for call in every_call() {
        for (index, spec) in call.specs().iter().enumerate() {
            if !spec.signer {
                continue;
            }
            let mut entries = call.entries();
            entries[index] = Account {
                signer: false,
                ..call.accounts[index].clone()
            }
            .into();
            let what = call.at(index);
            assert_refused(
                &call,
                &entries,
                &call.data,
                Some(BallastError::MissingSignature.into()),
                &what,
            );
        }
    }
}

/// Threat: T-09.
#[test]
fn each_account_the_instruction_changes_must_be_writable() {
    for call in every_call() {
        for (index, spec) in call.specs().iter().enumerate() {
            if !spec.writable {
                continue;
            }
            let mut entries = call.entries();
            entries[index] = call.accounts[index].clone().read_only().into();
            let what = call.at(index);
            assert_refused(
                &call,
                &entries,
                &call.data,
                Some(BallastError::NotWritable.into()),
                &what,
            );
        }
    }
}

/// A program the instruction calls, or the event authority, at another address.
///
/// Threat: T-05, T-73.
#[test]
fn each_account_at_a_fixed_address_must_be_at_it() {
    for call in every_call() {
        for (index, spec) in call.specs().iter().enumerate() {
            if spec.address.is_none() {
                continue;
            }
            let mut entries = call.entries();
            entries[index] = Account {
                key: STRANGER,
                ..call.accounts[index].clone()
            }
            .into();
            let what = call.at(index);
            assert_refused(
                &call,
                &entries,
                &call.data,
                Some(wrong_address(call.tag, spec)),
                &what,
            );
        }
    }
}

/// The error an instruction on an open venue refuses the account named `name` with when it is
/// not the one the venue pinned (ADR 0006), or `None` if the venue pins nothing there: the
/// lending market, the obligation and the reserves on Kamino; the trader account and the
/// markets on Phoenix.
fn wrong_pinned(name: &str) -> Option<ProgramError> {
    let error: ProgramError = match name {
        "lending_market" => KaminoError::WrongLendingMarket.into(),
        "obligation" => KaminoError::WrongObligation.into(),
        "collateral_reserve" | "debt_reserve" => KaminoError::WrongReserve.into(),
        "trader_account" => PhoenixError::WrongTraderAccount.into(),
        _ if name.starts_with("orderbook") || name.starts_with("splines") => {
            PhoenixError::UnknownMarket.into()
        }
        _ => return None,
    };
    Some(error)
}

/// Each account a venue pinned when it opened is the pinned one: the same bytes at another
/// address, another owner's obligation or trader account for instance, are refused. An
/// opening pins them, so it is left out.
///
/// Threat: T-01, T-02, T-03, T-15.
#[test]
fn each_pinned_venue_account_must_be_the_pinned_one() {
    let mut checked = HashSet::new();
    for call in every_call().filter(|call| !matches!(call.tag, Tag::OpenKamino | Tag::OpenPhoenix))
    {
        for (index, spec) in call.specs().iter().enumerate() {
            let Some(error) = wrong_pinned(spec.name) else {
                continue;
            };
            let mut entries = call.entries();
            entries[index] = Account {
                key: STRANGER,
                ..call.accounts[index].clone()
            }
            .into();
            assert_refused(&call, &entries, &call.data, Some(error), &call.at(index));
            checked.insert(call.tag.name());
        }
    }
    // Every instruction that acts on an open venue names what the venue pinned.
    let on_open_venues = Tag::ALL.iter().filter(|tag| {
        !matches!(
            tag,
            Tag::CreateAccount
                | Tag::OpenKamino
                | Tag::OpenPhoenix
                | Tag::UpdateSettings
                | Tag::ApplySettings
                | Tag::ClaimMargin
                | Tag::WithdrawTokens
                | Tag::CloseTokenAccount
                | Tag::WithdrawLamports
        )
    });
    for tag in on_open_venues {
        assert!(checked.contains(tag.name()), "{}", tag.name());
    }
}

/// No account fills two places: each place is checked for an account of its own. A place only
/// the venue checks is left out: Ballast passes on what it is given there.
///
/// Threat: T-08.
#[test]
fn one_account_in_two_places_is_refused() {
    for call in every_call() {
        for later in 1..call.accounts.len() {
            if call.specs()[later].checked_by_venue {
                continue;
            }
            for earlier in 0..later {
                let mut entries = call.entries();
                entries[later] = Entry::Duplicate(u8::try_from(earlier).unwrap());
                let what = format!("{} as {}", call.at(earlier), call.at(later));
                assert_refused(&call, &entries, &call.data, None, &what);
            }
        }
    }
}

/// Threat: T-09.
#[test]
fn missing_or_extra_accounts_are_refused() {
    for call in every_call() {
        let entries = call.entries();
        let name = call.tag.name();
        for count in 0..entries.len() {
            assert_refused(
                &call,
                &entries[..count],
                &call.data,
                Some(BallastError::WrongAccountCount.into()),
                &format!("{name} with {count} accounts"),
            );
        }
        let mut extra = entries;
        extra.push(Account::wallet(STRANGER).into());
        assert_refused(
            &call,
            &extra,
            &call.data,
            Some(BallastError::WrongAccountCount.into()),
            &format!("{name} with an extra account"),
        );
    }
}

/// Threat: T-09.
#[test]
fn arguments_of_another_length_are_refused() {
    for call in every_call() {
        let name = call.tag.name();
        let longer = [call.data.as_slice(), &[0]].concat();
        assert_refused(
            &call,
            &call.entries(),
            &longer,
            Some(BallastError::InvalidInstructionData.into()),
            &format!("{name} with a byte more"),
        );
        // The first byte is the tag: without it, the data names another instruction or none.
        if call.data.len() > 1 {
            let shorter = &call.data[..call.data.len() - 1];
            assert_refused(
                &call,
                &call.entries(),
                shorter,
                Some(BallastError::InvalidInstructionData.into()),
                &format!("{name} with a byte less"),
            );
        }
    }
}

/// Threat: T-61.
#[test]
fn under_another_address_every_instruction_is_refused() {
    for call in every_call() {
        let entries = call.entries();
        let outcome = run_as(&OTHER_PROGRAM, &entries, &call.data, &TestEnv::at(call.now));
        let name = call.tag.name();
        assert_eq!(
            outcome.result,
            Err(ProgramError::from(BallastError::WrongProgramId)),
            "{name}"
        );
        assert_eq!(
            Some(outcome.accounts),
            resolved(&entries),
            "{name}: changed"
        );
        assert_eq!(outcome.events, NO_EVENTS, "{name}: emitted");
    }
}
