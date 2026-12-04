//! `open_kamino` and `open_phoenix` on the host (ADR 0008): what each pins, when each refuses,
//! and the event each emits.
//!
//! Off-chain a CPI does nothing, so klend creates nothing here: these tests check what the
//! program decides and records around its calls. The fork tests send the same calls to klend.
#![allow(
    clippy::indexing_slicing,
    clippy::unwrap_used,
    reason = "test fixtures: a bad index or a fixture that does not build is a test bug, and \
              panics"
)]

mod common;

use ballast_program::error::BallastError;
use ballast_program::events::VenueOpened;
use ballast_program::instruction::Tag;
use ballast_program::state::{BallastAccount, PendingSettings, VenueKind};
use ballast_program::venues::kamino::{KaminoConfig, KaminoError};
use ballast_program::venues::phoenix::{PhoenixConfig, PhoenixError, PhoenixMarket};
use common::fixtures::{
    ACCOUNT, ballast_with, emitting, event, owner, program, read, settings, state,
    without_arguments,
};
use common::kamino::{self, OPEN_OBLIGATION};
use common::phoenix::{self, MARKETS, TRADER};
use common::{Account, Entry, NO_EVENTS, Outcome, TestEnv, run};
use pinocchio::program_error::ProgramError;

const NOW: i64 = 1_765_000_000;

/// The account's state: the fixtures' settings, its one event `create_account`'s, no venue.
fn fresh() -> BallastAccount {
    state(&settings(), PendingSettings::NONE)
}

/// `state` with Kamino opened as the fixtures open it.
fn with_kamino(mut state: BallastAccount) -> BallastAccount {
    state.open_venue(&kamino::config()).unwrap();
    state
}

/// `state` with Phoenix opened on every market of the fixtures.
fn with_phoenix(mut state: BallastAccount) -> BallastAccount {
    state.open_venue(&phoenix::config(MARKETS.len())).unwrap();
    state
}

/// Runs `tag` for the account in `state` with `venue`, the venue's accounts.
fn open_with(tag: Tag, state: &BallastAccount, venue: Vec<Account>) -> Outcome {
    let owner = match tag {
        Tag::OpenKamino => owner().writable(),
        _ => owner(),
    };
    let accounts = [vec![owner, ballast_with(state)], venue].concat();
    let entries = emitting(accounts.into_iter().map(Entry::from));
    run(&entries, &without_arguments(tag), &TestEnv::at(NOW))
}

/// Runs `open_kamino` for the account in `state`, with the Kamino accounts `change` makes.
fn open_kamino(state: &BallastAccount, change: impl FnOnce(&mut Vec<Account>)) -> Outcome {
    let mut open = kamino::open();
    change(&mut open);
    open_with(Tag::OpenKamino, state, [kamino::programs(), open].concat())
}

/// Runs `open_phoenix` for the account in `state` with `venue`, the Phoenix accounts.
fn open_phoenix(state: &BallastAccount, venue: Vec<Account>) -> Outcome {
    open_with(Tag::OpenPhoenix, state, venue)
}

/// The account's state after `outcome`.
fn state_after(outcome: &Outcome) -> BallastAccount {
    read(&outcome.accounts[1])
}

/// Asserts that `outcome` succeeded with one event: `venue` opened, or reopened, as the
/// account's event number 2.
fn assert_opened(outcome: &Outcome, venue: VenueKind, reopened: bool) {
    assert_eq!(outcome.result, Ok(()));
    assert_eq!(outcome.events.len(), 1);
    let expected = VenueOpened::new(&ACCOUNT, 2, TestEnv::moment(NOW), venue, reopened);
    assert_eq!(event::<VenueOpened>(&outcome.events[0]), expected);
    assert_eq!(state_after(outcome).event_count.get(), 2);
}

/// Asserts that `outcome` was refused with `error`, left the account as `state` and emitted
/// nothing.
fn assert_refused(outcome: &Outcome, error: impl Into<ProgramError>, state: &BallastAccount) {
    assert_eq!(outcome.result, Err(error.into()));
    assert_eq!(&state_after(outcome), state);
    assert_eq!(outcome.events, NO_EVENTS);
}

// open_kamino

#[test]
fn opening_kamino_pins_the_jlp_market_its_reserves_and_the_obligation() {
    let outcome = open_kamino(&fresh(), |_| {});
    assert_opened(&outcome, VenueKind::Kamino, false);
    let after = state_after(&outcome);
    assert_eq!(after.venue::<KaminoConfig>(), Ok(&kamino::config()));
    // Nothing else changes: the trading slot stays empty, the settings stay in force.
    assert_eq!(after.trading, fresh().trading);
    assert_eq!(after.settings, fresh().settings);
}

#[test]
fn kamino_opens_next_to_phoenix() {
    let outcome = open_kamino(&with_phoenix(fresh()), |_| {});
    assert_opened(&outcome, VenueKind::Kamino, false);
    let after = state_after(&outcome);
    assert_eq!(after.venue::<KaminoConfig>(), Ok(&kamino::config()));
    assert_eq!(
        after.venue::<PhoenixConfig>(),
        Ok(&phoenix::config(MARKETS.len()))
    );
}

/// klend closed the obligation after a withdrawal of everything: opening again creates it at
/// the pinned address, and the pinned addresses stay as they were.
#[test]
fn kamino_opens_again_once_klend_closed_the_obligation() {
    let opened = with_kamino(fresh());
    let outcome = open_kamino(&opened, |_| {});
    assert_opened(&outcome, VenueKind::Kamino, true);
    assert_eq!(state_after(&outcome).lending, opened.lending);
}

/// Threat: T-12.
#[test]
fn kamino_does_not_open_again_while_its_obligation_exists() {
    let opened = with_kamino(fresh());
    let outcome = open_kamino(&opened, |open| {
        open[OPEN_OBLIGATION] = kamino::obligation_with(|_| {});
    });
    assert_refused(&outcome, BallastError::VenueAlreadyOpen, &opened);
}

/// Opening again takes the pinned obligation only: the venue's addresses never change
/// (invariant 6).
///
/// Threat: T-01, T-12.
#[test]
fn kamino_opens_again_only_at_the_pinned_obligation() {
    let mut pinned = with_kamino(fresh());
    pinned.venue_mut::<KaminoConfig>().unwrap().obligation = [0x99; 32];
    let outcome = open_kamino(&pinned, |_| {});
    assert_refused(&outcome, KaminoError::WrongObligation, &pinned);
}

#[test]
fn a_lending_slot_this_program_cannot_read_is_refused() {
    let mut unknown = fresh();
    unknown.lending.kind = 7;
    let outcome = open_kamino(&unknown, |_| {});
    assert_refused(&outcome, BallastError::UnknownVenue, &unknown);
    // A configuration of a later layout than this program reads.
    let mut later = with_kamino(fresh());
    later.lending.config_version = 2;
    let outcome = open_kamino(&later, |_| {});
    assert_refused(&outcome, BallastError::UnsupportedVenueConfig, &later);
}

// open_phoenix

#[test]
fn opening_phoenix_pins_the_trader_account_and_one_to_three_markets() {
    for markets in 1..=MARKETS.len() {
        let outcome = open_phoenix(&fresh(), phoenix::open(markets));
        assert_opened(&outcome, VenueKind::Phoenix, false);
        let after = state_after(&outcome);
        assert_eq!(
            after.venue::<PhoenixConfig>(),
            Ok(&phoenix::config(markets)),
            "{markets} markets"
        );
        assert_eq!(after.lending, fresh().lending);
    }
}

/// The asset of each market is read from its order book, never taken from the client.
#[test]
fn each_markets_asset_comes_from_its_order_book() {
    let outcome = open_phoenix(&fresh(), phoenix::open(MARKETS.len()));
    let after = state_after(&outcome);
    let config = after.venue::<PhoenixConfig>().unwrap();
    let assets: Vec<u32> = config.markets().map(PhoenixMarket::asset_id).collect();
    assert_eq!(assets, MARKETS.map(|market| market.asset_id));
}

#[test]
fn phoenix_opens_next_to_kamino() {
    let outcome = open_phoenix(&with_kamino(fresh()), phoenix::open(2));
    assert_opened(&outcome, VenueKind::Phoenix, false);
    let after = state_after(&outcome);
    assert_eq!(after.venue::<KaminoConfig>(), Ok(&kamino::config()));
}

/// Threat: T-12.
#[test]
fn phoenix_opens_once() {
    let opened = with_phoenix(fresh());
    let outcome = open_phoenix(&opened, phoenix::open(1));
    assert_refused(&outcome, BallastError::VenueAlreadyOpen, &opened);
}

/// Anyone may register a trader account for the Ballast account, so the checks are what make
/// it the account's.
///
/// Threat: T-02.
#[test]
fn only_the_accounts_own_trader_account_is_pinned() {
    let cases: [(&str, Account); 4] = [
        (
            "another authority",
            Account::owned(
                TRADER,
                phoenix_owner(),
                phoenix::trader_data_with(&[0x99; 32], 32, |_| {}),
            ),
        ),
        (
            "another PDA index",
            Account::owned(
                TRADER,
                phoenix_owner(),
                phoenix::trader_data_with(&ACCOUNT, 32, |header| header.trader_pda_index = 1),
            ),
        ),
        (
            "a subaccount",
            Account::owned(
                TRADER,
                phoenix_owner(),
                phoenix::trader_data_with(&ACCOUNT, 32, |header| {
                    header.trader_subaccount_index = 1;
                }),
            ),
        ),
        (
            "an account not Phoenix's",
            Account::owned(
                TRADER,
                [0x99; 32],
                phoenix::trader_data_with(&ACCOUNT, 32, |_| {}),
            ),
        ),
    ];
    for (case, trader) in cases {
        let mut venue = phoenix::open(1);
        venue[0] = trader;
        let outcome = open_phoenix(&fresh(), venue);
        assert_eq!(
            outcome.result,
            Err(PhoenixError::NotTheTrader.into()),
            "{case}"
        );
        assert_eq!(outcome.events, NO_EVENTS, "{case}");
    }
}

#[test]
fn a_trader_account_with_room_for_fewer_positions_than_markets_is_refused() {
    let mut venue = phoenix::open(3);
    venue[0] = Account::owned(
        TRADER,
        phoenix_owner(),
        phoenix::trader_data_with(&ACCOUNT, 2, |_| {}),
    );
    let outcome = open_phoenix(&fresh(), venue);
    assert_refused(&outcome, PhoenixError::TooFewPositions, &fresh());
    // Room for as many as there are markets is enough.
    let mut venue = phoenix::open(2);
    venue[0] = Account::owned(
        TRADER,
        phoenix_owner(),
        phoenix::trader_data_with(&ACCOUNT, 2, |_| {}),
    );
    assert_opened(&open_phoenix(&fresh(), venue), VenueKind::Phoenix, false);
}

/// Threat: T-03, T-15.
#[test]
fn markets_must_be_phoenixs() {
    let not_phoenixs = || {
        let mut book = MARKETS[1].orderbook_account();
        book.owner = [0x99; 32];
        book
    };
    let another_discriminant = || {
        let mut book = MARKETS[1].orderbook_account();
        book.data[0] ^= 1;
        book
    };
    let short = || {
        let mut book = MARKETS[1].orderbook_account();
        book.data.truncate(32);
        book
    };
    let cases: [(&str, usize, Account); 4] = [
        ("an order book not Phoenix's", 3, not_phoenixs()),
        ("an account of another type", 3, another_discriminant()),
        ("an order book too short for its asset", 3, short()),
        (
            "splines at another address",
            4,
            Account {
                key: [0x99; 32],
                ..MARKETS[1].splines_account()
            },
        ),
    ];
    for (case, place, account) in cases {
        let mut venue = phoenix::open(2);
        venue[place] = account;
        let outcome = open_phoenix(&fresh(), venue);
        assert_eq!(
            outcome.result,
            Err(PhoenixError::NotAMarket.into()),
            "{case}"
        );
        assert_eq!(outcome.events, NO_EVENTS, "{case}");
    }
}

/// Another market's splines, Phoenix's own: the splines must be those of their order book.
///
/// Threat: T-15.
#[test]
fn a_markets_splines_must_be_its_own() {
    let mut venue = phoenix::open(2);
    venue[4] = MARKETS[0].splines_account();
    let outcome = open_phoenix(&fresh(), venue);
    assert_refused(&outcome, PhoenixError::NotAMarket, &fresh());
}

#[test]
fn markets_fill_their_places_from_the_first() {
    // No market at all.
    let outcome = open_phoenix(&fresh(), phoenix::open(0));
    assert_refused(&outcome, PhoenixError::InvalidMarkets, &fresh());
    // A market after an unused place.
    let mut venue = phoenix::open(1);
    venue[1] = program();
    venue[2] = program();
    venue[3] = MARKETS[1].orderbook_account();
    venue[4] = MARKETS[1].splines_account();
    let outcome = open_phoenix(&fresh(), venue);
    assert_refused(&outcome, PhoenixError::InvalidMarkets, &fresh());
    // An unused place takes this program for both of its accounts.
    let mut venue = phoenix::open(1);
    venue[3] = MARKETS[1].orderbook_account();
    let outcome = open_phoenix(&fresh(), venue);
    assert_refused(&outcome, PhoenixError::NotAMarket, &fresh());
}

#[test]
fn a_market_is_pinned_once() {
    let mut venue = phoenix::open(2);
    venue[3] = MARKETS[0].orderbook_account();
    venue[4] = MARKETS[0].splines_account();
    let outcome = open_phoenix(&fresh(), venue);
    assert_refused(&outcome, PhoenixError::InvalidMarkets, &fresh());
}

/// Phoenix's exchange program, which owns its trader accounts and markets.
fn phoenix_owner() -> pinocchio::pubkey::Pubkey {
    ballast_program::venues::phoenix::address::ETERNAL
}
