//! The owner's instructions on the account's own funds on the host (ADR 0008):
//! `withdraw_tokens`, `close_token_account` and `withdraw_lamports`. With the rent the second
//! returns, they are the only way value leaves the account, and the owner is the only
//! destination (invariant 2).
//!
//! SPL Token is modelled on the host (`common::token_model`), and `withdraw_lamports` calls
//! nothing, so these instructions run whole here: what moves, where it goes, and what is
//! refused. The account sits at its own address, so that its PDA can sign for SPL Token.
#![allow(
    clippy::indexing_slicing,
    clippy::unwrap_used,
    reason = "test fixtures: a bad index or a fixture that does not build is a test bug, and \
              panics"
)]

mod common;

use ballast_math::{Mode, Settings};
use ballast_program::error::BallastError;
use ballast_program::events::{FundsMoved, FundsOperation, Health, Moved};
use ballast_program::instruction::Tag;
use ballast_program::state::{BallastAccount, PendingSettings};
use common::fixtures::{
    OWNER, STRANGER, address, amount, ballast_at_its_address, emitting, event, owner, settings,
    state, token_program, without_arguments,
};
use common::{Account, Entry, NO_EVENTS, Outcome, TestEnv, run, token_model};
use pinocchio::program_error::ProgramError;
use pinocchio::pubkey::Pubkey;

const NOW: i64 = 1_765_000_000;

/// The mint of the fixtures' tokens: any mint, since tokens anyone sends to the account's
/// token accounts become the account's.
const MINT: Pubkey = [0x6D; 32];
const OTHER_MINT: Pubkey = [0x6E; 32];

/// The account's token account of [`MINT`], and the owner's.
const OWN_TOKENS: Pubkey = [0x61; 32];
const OWNERS_TOKENS: Pubkey = [0x62; 32];

/// What the fixtures' source holds.
const HELD: u64 = 1_000_000;

/// Lamports above its rent in the account, in the fixtures of `withdraw_lamports`.
const ABOVE_RENT: u64 = 123_456;

/// The account's address: `OWNER`'s account number 0.
fn pda() -> Pubkey {
    address(&OWNER, 0).0
}

/// The account's state: the fixtures' settings in force, nothing pending, no venue.
fn fresh() -> BallastAccount {
    state(&settings(), PendingSettings::NONE)
}

/// The account's token account of [`MINT`], holding `amount`.
fn own_tokens(amount: u64) -> Account {
    Account::token(OWN_TOKENS, MINT, pda(), amount)
}

/// The owner's token account of [`MINT`], holding `amount`.
fn owners_tokens(amount: u64) -> Account {
    Account::token(OWNERS_TOKENS, MINT, OWNER, amount)
}

/// A call of `tag`: the owner, signing, writable if the instruction sends it lamports; the
/// account at its own address, holding `state`; `between`; the event accounts.
#[derive(Clone)]
struct Call {
    tag: Tag,
    owner: Account,
    account: Account,
    between: Vec<Account>,
    data: Vec<u8>,
}

impl Call {
    /// A call of `tag` that succeeds: `withdraw_tokens` of a part of what the source holds,
    /// `close_token_account` of an empty token account, `withdraw_lamports` with
    /// [`ABOVE_RENT`] above the rent.
    fn new(tag: Tag) -> Self {
        let (between, data) = match tag {
            Tag::WithdrawTokens => (
                vec![own_tokens(HELD), owners_tokens(0), token_program()],
                amount(tag, 400_000),
            ),
            Tag::CloseTokenAccount => {
                (vec![own_tokens(0), token_program()], without_arguments(tag))
            }
            Tag::WithdrawLamports => (Vec::new(), without_arguments(tag)),
            _ => unreachable!(
                "not an instruction on the account's own funds: {}",
                tag.name()
            ),
        };
        let paid = tag.accounts()[0].writable;
        let call = Self {
            tag,
            owner: if paid { owner().writable() } else { owner() },
            account: ballast_at_its_address(&fresh()),
            between,
            data,
        };
        call.holding_above_rent(ABOVE_RENT)
    }

    /// The same call, the account holding `state`.
    fn with_state(self, state: &BallastAccount) -> Self {
        let lamports = self.account.lamports;
        Self {
            account: Account {
                lamports,
                ..ballast_at_its_address(state)
            },
            ..self
        }
    }

    /// The same call, the account holding `above` lamports above its rent.
    fn holding_above_rent(mut self, above: u64) -> Self {
        let rent = TestEnv::rent(self.account.data.len());
        self.account.lamports = rent.checked_add(above).unwrap();
        self
    }

    /// The same call, `account` at place `index` of the accounts between.
    fn with(mut self, index: usize, account: Account) -> Self {
        self.between[index] = account;
        self
    }

    /// The same call, with `data`.
    fn with_data(self, data: Vec<u8>) -> Self {
        Self { data, ..self }
    }

    /// The accounts, as the instruction takes them.
    fn accounts(&self) -> Vec<Account> {
        [
            vec![self.owner.clone(), self.account.clone()],
            self.between.clone(),
        ]
        .concat()
    }

    fn run(&self) -> Outcome {
        let entries = emitting(self.accounts().into_iter().map(Entry::from));
        run(&entries, &self.data, &TestEnv::at(NOW))
    }

    /// Asserts that the call succeeded and emitted `moved`, as the account's second event.
    fn assert_moved(&self, outcome: &Outcome, moved: &Moved) {
        let name = self.tag.name();
        assert_eq!(outcome.result, Ok(()), "{name}");
        assert_eq!(outcome.events.len(), 1, "{name}");
        let expected = FundsMoved::new(&pda(), 2, TestEnv::moment(NOW), moved);
        assert_eq!(event::<FundsMoved>(&outcome.events[0]), expected, "{name}");
    }

    /// Asserts that the call was refused with `error`, changed nothing and emitted nothing.
    fn assert_refused(&self, outcome: &Outcome, error: impl Into<ProgramError>, what: &str) {
        let what = format!("{} {what}", self.tag.name());
        assert_eq!(outcome.result, Err(error.into()), "{what}");
        let before = emitting(self.accounts().into_iter().map(Entry::from));
        let unchanged: Vec<Account> = before
            .into_iter()
            .map(|entry| match entry {
                Entry::Account(account) => account,
                Entry::Duplicate(_) => unreachable!("the calls repeat no account"),
            })
            .collect();
        assert_eq!(outcome.accounts, unchanged, "{what}: changed");
        assert_eq!(outcome.events, NO_EVENTS, "{what}: emitted");
    }
}

/// What `withdraw_tokens` records for `amount` of [`MINT`].
fn tokens_withdrawn(amount: u64) -> Moved {
    Moved {
        operation: FundsOperation::WithdrawTokens,
        mint: MINT,
        amount,
        queued: false,
        health: Health::NONE,
    }
}

// withdraw_tokens -----------------------------------------------------------------------------

/// Threat: T-04.
#[test]
fn tokens_go_from_the_account_to_the_owners_token_account() {
    let call = Call::new(Tag::WithdrawTokens);
    let outcome = call.run();
    call.assert_moved(&outcome, &tokens_withdrawn(400_000));
    assert_eq!(outcome.accounts[2], own_tokens(600_000));
    assert_eq!(outcome.accounts[3], owners_tokens(400_000));
}

#[test]
fn all_the_source_holds_is_u64_max() {
    let call = Call::new(Tag::WithdrawTokens).with_data(amount(Tag::WithdrawTokens, u64::MAX));
    let outcome = call.run();
    call.assert_moved(&outcome, &tokens_withdrawn(HELD));
    assert_eq!(outcome.accounts[2], own_tokens(0));
    assert_eq!(outcome.accounts[3], owners_tokens(HELD));
}

#[test]
fn nothing_to_withdraw_is_refused() {
    let call = Call::new(Tag::WithdrawTokens).with_data(amount(Tag::WithdrawTokens, 0));
    call.assert_refused(&call.run(), BallastError::ZeroAmount, "of nothing");
    let call = Call::new(Tag::WithdrawTokens)
        .with(0, own_tokens(0))
        .with_data(amount(Tag::WithdrawTokens, u64::MAX));
    call.assert_refused(&call.run(), BallastError::ZeroAmount, "of all of nothing");
}

#[test]
fn more_than_the_source_holds_is_refused() {
    let more = HELD.checked_add(1).unwrap();
    let call = Call::new(Tag::WithdrawTokens).with_data(amount(Tag::WithdrawTokens, more));
    call.assert_refused(&call.run(), token_model::INSUFFICIENT_FUNDS, "of more");
}

/// The destination is a token account of the owner, of the source's mint, and nothing else
/// (invariant 2).
///
/// Threat: T-04.
#[test]
fn tokens_reach_only_the_owners_token_account_of_their_mint() {
    let mut frozen = owners_tokens(0);
    frozen.data[108] = 2;
    let token_2022 = Pubkey::from(*b"TokenzQdBNbLqP5VEhdkAS6EPFLC1PHn");
    let cases = [
        (
            "a stranger's",
            Account::token(OWNERS_TOKENS, MINT, STRANGER, 0),
        ),
        (
            "the owner's of another mint",
            Account::token(OWNERS_TOKENS, OTHER_MINT, OWNER, 0),
        ),
        (
            "the account's own",
            Account::token(OWNERS_TOKENS, MINT, pda(), 0),
        ),
        ("the owner's, frozen", frozen),
        (
            "the owner's under another token program",
            Account {
                owner: token_2022,
                ..owners_tokens(0)
            },
        ),
        ("the owner's wallet", Account::wallet(OWNER).writable()),
    ];
    for (case, destination) in cases {
        let call = Call::new(Tag::WithdrawTokens).with(1, destination);
        call.assert_refused(&call.run(), BallastError::WrongTokenAccount, case);
    }
}

/// Only the account's own token accounts are sources: not the owner's, not a stranger's, not
/// those of the owner's other account, whose PDA would have to sign.
///
/// Threat: T-10.
#[test]
fn only_the_accounts_own_tokens_leave_it() {
    let other_account = address(&OWNER, 1).0;
    let cases = [
        ("the owner's", Account::token(OWN_TOKENS, MINT, OWNER, HELD)),
        (
            "a stranger's",
            Account::token(OWN_TOKENS, MINT, STRANGER, HELD),
        ),
        (
            "the owner's other account's",
            Account::token(OWN_TOKENS, MINT, other_account, HELD),
        ),
    ];
    for (case, source) in cases {
        let call = Call::new(Tag::WithdrawTokens).with(0, source);
        call.assert_refused(&call.run(), BallastError::WrongTokenAccount, case);
    }
}

// close_token_account -------------------------------------------------------------------------

#[test]
fn an_empty_token_account_closes_and_its_rent_goes_to_the_owner() {
    let call = Call::new(Tag::CloseTokenAccount);
    let rent = call.between[0].lamports;
    let outcome = call.run();
    call.assert_moved(
        &outcome,
        &Moved {
            operation: FundsOperation::CloseTokenAccount,
            mint: MINT,
            amount: rent,
            queued: false,
            health: Health::NONE,
        },
    );
    let owner = &outcome.accounts[0];
    assert_eq!(
        owner.lamports,
        call.owner.lamports.checked_add(rent).unwrap()
    );
    // Gone: no lamports, no data, the System program's.
    let closed = &outcome.accounts[2];
    assert_eq!(
        (closed.lamports, closed.data.len(), closed.owner),
        (0, 0, ballast_program::system::ID)
    );
}

#[test]
fn a_token_account_that_holds_tokens_stays_open() {
    let call = Call::new(Tag::CloseTokenAccount).with(0, own_tokens(1));
    call.assert_refused(
        &call.run(),
        token_model::NON_NATIVE_HAS_BALANCE,
        "holding tokens",
    );
}

/// Threat: T-10.
#[test]
fn only_the_accounts_own_token_accounts_close() {
    let other_account = address(&OWNER, 1).0;
    let cases = [
        ("the owner's", Account::token(OWN_TOKENS, MINT, OWNER, 0)),
        (
            "a stranger's",
            Account::token(OWN_TOKENS, MINT, STRANGER, 0),
        ),
        (
            "the owner's other account's",
            Account::token(OWN_TOKENS, MINT, other_account, 0),
        ),
    ];
    for (case, closed) in cases {
        let call = Call::new(Tag::CloseTokenAccount).with(0, closed);
        call.assert_refused(&call.run(), BallastError::WrongTokenAccount, case);
    }
}

// withdraw_lamports ---------------------------------------------------------------------------

#[test]
fn lamports_above_the_rent_go_to_the_owner() {
    let call = Call::new(Tag::WithdrawLamports);
    let outcome = call.run();
    call.assert_moved(
        &outcome,
        &Moved {
            operation: FundsOperation::WithdrawLamports,
            mint: [0; 32],
            amount: ABOVE_RENT,
            queued: false,
            health: Health::NONE,
        },
    );
    let rent = TestEnv::rent(call.account.data.len());
    assert_eq!(outcome.accounts[1].lamports, rent);
    assert_eq!(
        outcome.accounts[0].lamports,
        call.owner.lamports.checked_add(ABOVE_RENT).unwrap()
    );
}

#[test]
fn the_rent_stays_in_the_account() {
    let call = Call::new(Tag::WithdrawLamports).holding_above_rent(0);
    call.assert_refused(&call.run(), BallastError::ZeroAmount, "at its rent");
}

// All three -----------------------------------------------------------------------------------

const ALL: [Tag; 3] = [
    Tag::WithdrawTokens,
    Tag::CloseTokenAccount,
    Tag::WithdrawLamports,
];

#[test]
fn only_the_owner_takes_funds_out() {
    for tag in ALL {
        let mut call = Call::new(tag);
        call.owner = Account {
            key: STRANGER,
            ..call.owner
        };
        call.assert_refused(
            &call.run(),
            BallastError::NotTheOwner,
            "signed by a stranger",
        );
    }
}

/// The owner's funds come out whatever the settings and whatever is open at the venues: none
/// of the three reads either.
///
/// Threat: T-56.
#[test]
fn funds_come_out_whatever_the_mode_and_the_venues() {
    for mode in [Mode::Off, Mode::WarnOnly, Mode::Protect] {
        let settings = Settings { mode, ..settings() };
        let both_open = common::phoenix::opened(common::kamino::opened(state(
            &settings,
            PendingSettings::NONE,
        )));
        for tag in ALL {
            let call = Call::new(tag).with_state(&both_open);
            assert_eq!(call.run().result, Ok(()), "{} in {mode:?}", tag.name());
        }
    }
}
