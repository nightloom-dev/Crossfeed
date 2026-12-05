//! What klend checks of the accounts the program passes it without a check of its own (review
//! R1, R10; threat model T-01, T-03): the accounts the program's lists mark as the venue's to
//! check. Each reserve's oracles, which klend compares with the reserve's configuration; the
//! market's authority, which it derives from the market; the obligation's account in each
//! reserve's farm, which Kamino Farms derives from the obligation; and at opening the
//! obligation and the user metadata, which klend derives from the account.
//!
//! Through the program's SBF build, klend refuses each of them wrong, an address of the
//! caller's choice or another account's own, and the whole transaction with it: nothing moves.

use ballast_fork::{Address, ForkError, Receipt};
use ballast_program::instruction::Tag;
use ballast_program::venues::kamino::{KLEND_PROGRAM_ID, KaminoError};

use crate::account::{Ballast, Beside, settings};
use crate::capabilities::Holdings;
use crate::client::{Places, TOKEN, amount, code, refused};

/// Anchor's refusal of an account at an address its seeds do not derive.
const SEEDS: (u32, &str) = (2006, "ConstraintSeeds");
/// Anchor's refusal of an account of another type.
const DISCRIMINATOR: (u32, &str) = (3002, "AccountDiscriminatorMismatch");
/// klend's refusals of an oracle its reserve's configuration does not name.
const PYTH: (u32, &str) = (6054, "InvalidPythPriceAccount");
const SWITCHBOARD: (u32, &str) = (6055, "InvalidSwitchboardAccount");
const SCOPE: (u32, &str) = (6056, "InvalidScopePriceAccount");
/// klend's refusal, as it refreshes the obligation's farms, of a farm account that is not the
/// obligation's.
const NOT_THE_OBLIGATIONS: (u32, &str) = (6006, "InvalidAccountInput");
/// What the account borrows or deposits in a case: well inside what its collateral allows.
const ASKED: u64 = 100 * TOKEN;

/// The account, with JLP deposited as collateral, and a second account beside it, opened the
/// same way: the owner of the first is the caller, who may name the second's accounts.
fn two_accounts(name: &str) -> (Ballast, Beside) {
    let mut ballast = Ballast::opened(name);
    let jlp = ballast
        .places
        .get("collateral_liquidity_mint")
        .unwrap()
        .to_bytes();
    ballast.fund(&jlp, 10_000 * TOKEN);
    ballast
        .send(
            Tag::DepositCollateral,
            &Places::new(),
            &amount(5_000 * TOKEN),
        )
        .unwrap();
    let other = ballast.beside(&format!("{name}: another"), &settings());
    (ballast, other)
}

/// The place `name` of `other`'s accounts.
fn others(ballast: &mut Ballast, other: &mut Beside, name: &str) -> Address {
    ballast.acting_as(other, |other| other.places.get(name).unwrap())
}

/// Sends `tag` for `ASKED` with `place` at `wrong`: the code it is refused with and the logs,
/// once checked that nothing moved.
fn refused_at(
    ballast: &mut Ballast,
    tag: Tag,
    place: &'static str,
    wrong: Address,
) -> (u32, Vec<String>) {
    let before = Holdings::of(ballast);
    let sent: Result<Receipt, ForkError> =
        ballast.send(tag, &Places::new().with(place, wrong), &amount(ASKED));
    let refusal = refused(sent);
    assert_eq!(
        Holdings::of(ballast),
        before,
        "{} with {place} wrong",
        tag.name()
    );
    refusal
}

/// Each reserve's oracles, in the refresh of a borrow and of a deposit: klend refuses an
/// oracle its reserve's configuration does not name, the other reserve's Scope prices or none
/// where it names one, and one where it names none.
///
/// Threat: T-03.
#[test]
#[ignore = "needs the mainnet snapshot and the SBF build: make fork-test"]
fn klend_refuses_an_oracle_the_reserve_does_not_name() {
    let (mut ballast, _) = two_accounts("klend checks: oracles");
    let none = Address::new_from_array(KLEND_PROGRAM_ID);
    let jlp_scope = ballast.places.get("collateral_scope_prices").unwrap();
    let usdc_scope = ballast.places.get("debt_scope_prices").unwrap();
    assert_ne!(jlp_scope, usdc_scope);
    let cases = [
        ("collateral_scope_prices", usdc_scope, SCOPE),
        ("collateral_scope_prices", none, SCOPE),
        ("collateral_pyth", jlp_scope, PYTH),
        ("collateral_switchboard_price", jlp_scope, SWITCHBOARD),
        ("collateral_switchboard_twap", jlp_scope, SWITCHBOARD),
        ("debt_scope_prices", jlp_scope, SCOPE),
        ("debt_scope_prices", none, SCOPE),
        ("debt_pyth", usdc_scope, PYTH),
        ("debt_switchboard_price", usdc_scope, SWITCHBOARD),
        ("debt_switchboard_twap", usdc_scope, SWITCHBOARD),
    ];
    for tag in [Tag::Borrow, Tag::DepositCollateral] {
        for (place, wrong, refusal) in cases {
            let (error, logs) = refused_at(&mut ballast, tag, place, wrong);
            check(error, &logs, refusal, &format!("{}: {place}", tag.name()));
        }
    }
}

/// The market's authority, and the obligation's accounts in the reserves' farms: klend refuses
/// another address for the authority, and Kamino's checks refuse another obligation's farm
/// account, even a real one of another account's, the one a signed CPI would write.
///
/// Threat: T-01, T-03.
#[test]
#[ignore = "needs the mainnet snapshot and the SBF build: make fork-test"]
fn klend_refuses_another_authority_or_another_obligations_farm_account() {
    let (mut ballast, mut other) = two_accounts("klend checks: farms");
    let anyone = ballast.fork.payer();
    let farms_config = ballast.fork.address("kamino.farms_global_config").unwrap();
    for tag in [Tag::Borrow, Tag::DepositCollateral] {
        let (error, logs) = refused_at(&mut ballast, tag, "lending_market_authority", anyone);
        check(error, &logs, SEEDS, &format!("{}: authority", tag.name()));
    }
    for (tag, place) in [
        (Tag::DepositCollateral, "collateral_obligation_farm"),
        (Tag::Borrow, "debt_obligation_farm"),
    ] {
        let theirs = others(&mut ballast, &mut other, place);
        assert_ne!(theirs, ballast.places.get(place).unwrap());
        let (error, logs) = refused_at(&mut ballast, tag, place, theirs);
        check(error, &logs, NOT_THE_OBLIGATIONS, place);
        let (error, logs) = refused_at(&mut ballast, tag, place, farms_config);
        check(error, &logs, DISCRIMINATOR, place);
        // No farm account where the reserve has a farm: the program's own check.
        let none = Address::new_from_array(KLEND_PROGRAM_ID);
        let (error, _) = refused_at(&mut ballast, tag, place, none);
        assert_eq!(error, code(KaminoError::WrongFarm), "{place}");
    }
}

/// Opening Kamino: klend refuses an obligation or user metadata other than the ones it derives
/// from the account, another account's or an address of the caller's choice, and Kamino Farms
/// the obligation's farm accounts at another address. Nothing opens.
///
/// Threat: T-01.
#[test]
#[ignore = "needs the mainnet snapshot and the SBF build: make fork-test"]
fn opening_kamino_takes_only_what_klend_derives() {
    let mut fresh = Ballast::new("klend checks: opening");
    fresh.create(&settings()).unwrap();
    let mut other = fresh.beside("klend checks: opening, another", &settings());
    let anyone = fresh.fork.payer();
    let farms_config = fresh.fork.address("kamino.farms_global_config").unwrap();
    let cases = [
        ("obligation", others(&mut fresh, &mut other, "obligation")),
        ("obligation", anyone),
        (
            "user_metadata",
            others(&mut fresh, &mut other, "user_metadata"),
        ),
        ("user_metadata", anyone),
        ("lending_market_authority", anyone),
        ("collateral_obligation_farm", farms_config),
        ("debt_obligation_farm", farms_config),
    ];
    for (place, wrong) in cases {
        let (fork, places) = (fresh.fork.clone(), fresh.places.clone());
        let sent = fresh.open_kamino_with(&Places::new().with(place, wrong));
        let (error, logs) = refused(sent);
        check(error, &logs, SEEDS, place);
        assert_eq!(fresh.state().lending.kind, 0, "{place}: opened");
        (fresh.fork, fresh.places) = (fork, places);
    }
}

/// Checks a refusal's code against `refusal`, whose name the logs carry.
fn check(error: u32, logs: &[String], refusal: (u32, &str), case: &str) {
    let (expected, name) = refusal;
    assert_eq!(error, expected, "{case}: {logs:#?}");
    assert!(
        logs.iter().any(|log| log.contains(name)),
        "{case}: {logs:#?}"
    );
}
