//! A plain Kamino account on the fork: it deposits JLP, borrows USDC, and is liquidated
//! when JLP crashes. This is what the crash test compares a Ballast account with.
//!
//! Like the other fork tests, these need the mainnet snapshot (`make fork-test`) and
//! assert relations that hold for any recent mainnet state: amounts are set relative to
//! the account's limits, not to one day's prices.
#![allow(
    clippy::unwrap_used,
    clippy::expect_used,
    clippy::panic,
    clippy::arithmetic_side_effects,
    missing_docs
)]

use std::num::NonZeroU64;

use ballast_fork::{
    AccountMeta, Address, Fork, ForkError, Instruction, KaminoObligation, KaminoReserve, Keypair,
    ObligationHealth, PriceChecks, Scale, Signer as _, keypair,
};

mod common;
use common::fork;

/// One token in its smallest unit: JLP and USDC both have 6 decimals.
const JLP: u64 = 1_000_000;
const USDC: u64 = 1_000_000;
/// What the plain account deposits.
const DEPOSIT: u64 = 10_000 * JLP;
/// Basis points.
const BPS: u128 = 10_000;

fn mints(fork: &Fork) -> (Address, Address) {
    (
        fork.address("tokens.jlp_mint").unwrap(),
        fork.address("tokens.usdc_mint").unwrap(),
    )
}

/// The USDC that `share_bps` of the account's borrow limit buys, at Kamino's USDC price.
fn usdc_for(fork: &mut Fork, health: &ObligationHealth, share_bps: u128) -> u64 {
    let usdc_price_sf = fork
        .kamino()
        .price(KaminoReserve::Usdc)
        .unwrap()
        .market_price_sf;
    let value_sf = health.borrow_limit_sf * share_bps / BPS;
    u64::try_from(value_sf * u128::from(USDC) / usdc_price_sf).unwrap()
}

/// What `amount` of a reserve's token is worth at its price as of the last refresh, in
/// dollars scaled by 2^60.
fn value_sf(fork: &mut Fork, reserve: KaminoReserve, amount: u64) -> u128 {
    let price_sf = fork.kamino().price(reserve).unwrap().market_price_sf;
    // JLP and USDC both have 6 decimals.
    u128::from(amount) * price_sf / 1_000_000
}

/// A plain account: `DEPOSIT` of JLP, and USDC borrowed up to `share_bps` of its borrow
/// limit, which stays in the owner's wallet.
fn plain_account(fork: &mut Fork, name: &str, share_bps: u128) -> (Keypair, KaminoObligation) {
    let owner = keypair(name);
    let (jlp, _) = mints(fork);
    fork.set_token_balance(&owner.pubkey(), &jlp, DEPOSIT)
        .unwrap();
    let account = fork.kamino().open_obligation(&owner).unwrap();
    fork.kamino().deposit(&account, &owner, DEPOSIT).unwrap();
    let health = fork.kamino().health(&account).unwrap();
    let borrowed = usdc_for(fork, &health, share_bps);
    fork.kamino().borrow(&account, &owner, borrowed).unwrap();
    (owner, account)
}

/// The scale of JLP's price at which the account's debt value is `bps` of its liquidation
/// limit: `10_000` puts it on the limit.
fn jlp_scale_to(health: &ObligationHealth, bps: u128) -> Scale {
    let ratio_bps = health.debt_value_sf * BPS / health.liquidation_limit_sf;
    // Collateral is JLP alone, so the liquidation limit moves with JLP's price.
    let numerator = u64::try_from(ratio_bps * BPS / bps).unwrap();
    Scale::ratio(numerator, NonZeroU64::new(10_000).unwrap())
}

fn kamino_error(result: Result<impl std::fmt::Debug, ForkError>) -> Vec<String> {
    match result {
        Err(ForkError::Transaction { logs, .. }) => logs,
        other => panic!("expected Kamino to refuse, got {other:?}"),
    }
}

fn logged(logs: &[String], text: &str) -> bool {
    logs.iter().any(|line| line.contains(text))
}

#[test]
#[ignore = "needs the mainnet snapshot: make fork-test"]
fn a_plain_account_deposits_jlp_and_borrows_usdc() -> Result<(), ForkError> {
    let mut fork = fork();
    let (jlp, usdc) = mints(&fork);
    let owner = keypair("plain account");
    fork.set_token_balance(&owner.pubkey(), &jlp, DEPOSIT)?;

    let account = fork.kamino().open_obligation(&owner)?;
    assert_eq!(account.owner, owner.pubkey());
    assert_eq!(fork.kamino().obligation(account.address)?, account);
    let opened = fork.kamino().health(&account)?;
    assert_eq!(opened.collateral_value_sf, 0);
    assert_eq!(opened.usdc_debt, 0);
    assert!(!opened.is_liquidatable());

    fork.kamino().deposit(&account, &owner, DEPOSIT)?;
    assert_eq!(fork.token_balance(&owner.pubkey(), &jlp)?, 0);
    let deposited = fork.kamino().health(&account)?;
    // The collateral is worth the JLP deposited, give or take the rounding of Kamino's
    // collateral tokens.
    let worth = value_sf(&mut fork, KaminoReserve::Jlp, DEPOSIT);
    assert!(deposited.collateral_value_sf.abs_diff(worth) <= worth / 1_000_000);
    assert_eq!(deposited.debt_value_sf, 0);
    // Both limits are shares of the collateral's value, the liquidation one the larger.
    assert!(0 < deposited.borrow_limit_sf);
    assert!(deposited.borrow_limit_sf < deposited.liquidation_limit_sf);
    assert!(deposited.liquidation_limit_sf < deposited.collateral_value_sf);

    let amount = usdc_for(&mut fork, &deposited, 5_000);
    fork.kamino().borrow(&account, &owner, amount)?;
    assert_eq!(fork.token_balance(&owner.pubkey(), &usdc)?, amount);
    let borrowed = fork.kamino().health(&account)?;
    // An origination fee, if the reserve charges one, is added to the debt.
    assert!(borrowed.usdc_debt >= amount);
    assert!(borrowed.debt_value_sf >= value_sf(&mut fork, KaminoReserve::Usdc, amount));
    assert!(borrowed.debt_value_sf < borrowed.borrow_limit_sf);
    assert_eq!(borrowed.collateral_value_sf, deposited.collateral_value_sf);
    assert!(!borrowed.is_liquidatable());
    Ok(())
}

#[test]
#[ignore = "needs the mainnet snapshot: make fork-test"]
fn kamino_refuses_a_borrow_beyond_the_borrow_limit() -> Result<(), ForkError> {
    let mut fork = fork();
    let (jlp, usdc) = mints(&fork);
    let owner = keypair("greedy account");
    fork.set_token_balance(&owner.pubkey(), &jlp, DEPOSIT)?;
    let account = fork.kamino().open_obligation(&owner)?;
    fork.kamino().deposit(&account, &owner, DEPOSIT)?;
    let deposited = fork.kamino().health(&account)?;

    let too_much = usdc_for(&mut fork, &deposited, 10_100);
    let logs = kamino_error(fork.kamino().borrow(&account, &owner, too_much));
    assert!(logged(&logs, "BorrowTooLarge"), "{logs:#?}");
    assert_eq!(fork.token_balance(&owner.pubkey(), &usdc)?, 0);
    assert_eq!(fork.kamino().health(&account)?, deposited);

    let within = usdc_for(&mut fork, &deposited, 9_900);
    fork.kamino().borrow(&account, &owner, within)?;
    assert_eq!(fork.token_balance(&owner.pubkey(), &usdc)?, within);
    Ok(())
}

#[test]
#[ignore = "needs the mainnet snapshot: make fork-test"]
fn a_crash_through_the_liquidation_limit_lets_anyone_liquidate_a_plain_account()
-> Result<(), ForkError> {
    let mut fork = fork();
    let (jlp, usdc) = mints(&fork);
    let (_, account) = plain_account(&mut fork, "plain account", 7_500);
    let before = fork.kamino().health(&account)?;
    let liquidator = keypair("liquidator");
    fork.set_token_balance(&liquidator.pubkey(), &usdc, before.usdc_debt)?;

    let logs = kamino_error(
        fork.kamino()
            .liquidate(&account, &liquidator, before.usdc_debt),
    );
    assert!(logged(&logs, "ObligationHealthy"), "{logs:#?}");

    // JLP falls 5% past the price at which the debt reaches the liquidation limit.
    fork.kamino()
        .scale_price(KaminoReserve::Jlp, jlp_scale_to(&before, 10_500))?;
    let crashed = fork.kamino().health(&account)?;
    assert!(crashed.is_liquidatable());
    assert_eq!(crashed.usdc_debt, before.usdc_debt);

    let liquidation = fork
        .kamino()
        .liquidate(&account, &liquidator, crashed.usdc_debt)?;
    // Kamino lets a liquidator repay a part of the debt at a time (the close factor)...
    assert!(0 < liquidation.repaid && liquidation.repaid < crashed.usdc_debt);
    // ...and pays it in JLP worth more than it repaid: the liquidation bonus.
    let repaid_sf = value_sf(&mut fork, KaminoReserve::Usdc, liquidation.repaid);
    let received_sf = value_sf(&mut fork, KaminoReserve::Jlp, liquidation.received);
    assert!(received_sf > repaid_sf, "{received_sf} <= {repaid_sf}");
    assert_eq!(
        fork.token_balance(&liquidator.pubkey(), &jlp)?,
        liquidation.received
    );

    // Kamino settles the debt to a fraction of a unit and rounds the repayment up, so
    // what is left, rounded up, can be one unit more.
    let after = fork.kamino().health(&account)?;
    let left = crashed.usdc_debt - liquidation.repaid;
    assert!((left..=left + 1).contains(&after.usdc_debt), "{after:?}");
    // The account lost more collateral than the liquidator received: Kamino keeps a
    // share of the bonus.
    assert!(after.collateral_value_sf + received_sf < crashed.collateral_value_sf);
    Ok(())
}

#[test]
#[ignore = "needs the mainnet snapshot: make fork-test"]
fn a_sudden_fall_blocks_borrowing_but_not_depositing_repaying_or_liquidating()
-> Result<(), ForkError> {
    let mut fork = fork();
    let (jlp, usdc) = mints(&fork);
    let (owner, account) = plain_account(&mut fork, "plain account", 7_500);
    let before = fork.kamino().health(&account)?;

    // JLP falls past the liquidation limit at once: its TWAP has not followed yet.
    fork.kamino()
        .scale_spot_price(KaminoReserve::Jlp, jlp_scale_to(&before, 10_500))?;
    fork.kamino().refresh(&[KaminoReserve::Jlp])?;
    let checks = fork.kamino().price(KaminoReserve::Jlp)?.checks;
    assert!(!checks.passed(PriceChecks::TWAP), "{checks:?}");
    assert!(checks.passed(PriceChecks::LOADED));
    assert!(checks.passed(PriceChecks::AGE));
    assert!(checks.passed(PriceChecks::USAGE_ALLOWED));

    let logs = kamino_error(fork.kamino().borrow(&account, &owner, USDC));
    assert!(logged(&logs, "PriceTooDivergentFromTwap"), "{logs:#?}");

    // What Ballast would do to protect the account: repay some debt, add collateral.
    let repaid = before.usdc_debt / 100;
    fork.kamino().repay(&account, &owner, repaid)?;
    fork.set_token_balance(&owner.pubkey(), &jlp, DEPOSIT / 100)?;
    fork.kamino().deposit(&account, &owner, DEPOSIT / 100)?;
    let protected = fork.kamino().health(&account)?;
    assert_eq!(protected.usdc_debt, before.usdc_debt - repaid);

    let liquidator = keypair("liquidator");
    fork.set_token_balance(&liquidator.pubkey(), &usdc, protected.usdc_debt)?;
    assert!(protected.is_liquidatable());
    let liquidation = fork
        .kamino()
        .liquidate(&account, &liquidator, protected.usdc_debt)?;
    assert!(liquidation.repaid > 0);
    Ok(())
}

#[test]
#[ignore = "needs the mainnet snapshot: make fork-test"]
fn anyone_may_repay_an_accounts_debt() -> Result<(), ForkError> {
    let mut fork = fork();
    let (_, usdc) = mints(&fork);
    let (owner, account) = plain_account(&mut fork, "plain account", 5_000);
    let before = fork.kamino().health(&account)?;
    let held = fork.token_balance(&owner.pubkey(), &usdc)?;

    let friend = keypair("friend");
    fork.set_token_balance(&friend.pubkey(), &usdc, 1_000 * USDC)?;
    fork.kamino().repay(&account, &friend, 1_000 * USDC)?;

    assert_eq!(fork.token_balance(&friend.pubkey(), &usdc)?, 0);
    assert_eq!(fork.token_balance(&owner.pubkey(), &usdc)?, held);
    let after = fork.kamino().health(&account)?;
    assert_eq!(after.usdc_debt, before.usdc_debt - 1_000 * USDC);
    Ok(())
}

#[test]
#[ignore = "needs the mainnet snapshot: make fork-test"]
fn an_owner_opens_one_default_obligation() -> Result<(), ForkError> {
    let mut fork = fork();
    let owner = keypair("plain account");
    fork.kamino().open_obligation(&owner)?;
    assert!(matches!(
        fork.kamino().open_obligation(&owner),
        Err(ForkError::Transaction { .. })
    ));
    Ok(())
}

#[test]
#[ignore = "needs the mainnet snapshot: make fork-test"]
fn the_fork_sets_token_accounts_the_token_program_accepts() -> Result<(), ForkError> {
    let mut fork = fork();
    let (_, usdc) = mints(&fork);
    let supply = |fork: &Fork| {
        let mint = fork.account(&usdc).unwrap();
        u64::from_le_bytes(mint.data[36..44].try_into().unwrap())
    };
    let issued = supply(&fork);
    let alice = keypair("alice");
    let bob = keypair("bob");
    let from = fork.set_token_balance(&alice.pubkey(), &usdc, 70 * USDC)?;
    assert_eq!(supply(&fork), issued + 70 * USDC);
    fork.set_token_balance(&alice.pubkey(), &usdc, 50 * USDC)?;
    assert_eq!(supply(&fork), issued + 50 * USDC);

    // Bob's account comes from the associated token program, Alice's from the fork:
    // they are at the addresses the fork derives, and mainnet's token program moves
    // tokens between them.
    let token_program = fork.address("spl_token")?;
    let to = fork.token_account(&bob.pubkey(), &usdc)?;
    let create = Instruction {
        program_id: fork.address("spl_associated_token")?,
        accounts: vec![
            AccountMeta::new(fork.payer(), true),
            AccountMeta::new(to, false),
            AccountMeta::new_readonly(bob.pubkey(), false),
            AccountMeta::new_readonly(usdc, false),
            AccountMeta::new_readonly(Address::default(), false),
            AccountMeta::new_readonly(token_program, false),
        ],
        // CreateIdempotent.
        data: vec![1],
    };
    fork.send(&[create])?;
    assert_eq!(fork.token_balance(&bob.pubkey(), &usdc)?, 0);

    let mut transfer = 20 * USDC;
    let mut data = vec![3];
    data.extend_from_slice(&transfer.to_le_bytes());
    let pay = Instruction {
        program_id: token_program,
        accounts: vec![
            AccountMeta::new(from, false),
            AccountMeta::new(to, false),
            AccountMeta::new_readonly(alice.pubkey(), true),
        ],
        data,
    };
    fork.send_signed(&[pay], &[&alice])?;
    assert_eq!(fork.token_balance(&alice.pubkey(), &usdc)?, 30 * USDC);
    assert_eq!(fork.token_balance(&bob.pubkey(), &usdc)?, transfer);

    // The fork tops up an account the program created, keeping it.
    transfer += 5 * USDC;
    fork.set_token_balance(&bob.pubkey(), &usdc, transfer)?;
    assert_eq!(fork.token_balance(&bob.pubkey(), &usdc)?, transfer);
    assert_eq!(supply(&fork), issued + 30 * USDC + transfer);
    Ok(())
}
