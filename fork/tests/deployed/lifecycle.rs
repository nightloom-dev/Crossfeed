//! An owner's account from start to finish: every owner instruction through the program, its
//! CPIs into the venues' mainnet programs signed by the account's address.

use std::time::Duration;

use ballast_fork::{AccountMeta, Address, Instruction, Signer as _, keypair};
use ballast_program::error::BallastError;
use ballast_program::events::{FundsMoved, FundsOperation, SettingsChange, SettingsChanged};
use ballast_program::instruction::Tag;
use ballast_program::state::{BallastAccount, SETTINGS_DELAY_SECONDS, SettingsData};
use ballast_program::venues::kamino::KaminoConfig;
use ballast_program::venues::phoenix::PhoenixConfig;
use ballast_program::venues::phoenix::address::{PHOENIX_USDC_MINT, USDC_MINT};

use crate::account::{Ballast, SYMBOLS, address, settings, wallet};
use crate::client::{Places, TOKEN, amount, code, program, refused, units};

/// The collateral the lending tests deposit: 10,000 JLP.
const COLLATERAL: u64 = 10_000 * TOKEN;

#[test]
#[ignore = "needs the mainnet snapshot and the SBF build: make fork-test"]
pub(crate) fn the_owner_creates_the_account_and_opens_both_venues() {
    let mut ballast = Ballast::new("lifecycle: open");

    let receipt = ballast.create(&settings()).unwrap();
    println!("create_account: {} CU", units(&receipt));
    let created = ballast.fork.account(&ballast.account).unwrap();
    assert_eq!(created.owner, program());
    assert_eq!(created.data.len(), BallastAccount::LEN);
    let state = ballast.state();
    assert_eq!(state.owner, ballast.owner.pubkey().to_bytes());
    assert_eq!(state.bump, ballast.bump);
    assert_eq!(state.settings, settings());

    let receipt = ballast.open_kamino().unwrap();
    println!("open_kamino: {} CU", units(&receipt));
    let obligation = ballast.places.get("obligation").unwrap();
    let opened = ballast.fork.kamino().obligation(obligation).unwrap();
    assert_eq!(opened.owner, ballast.account);

    let receipt = ballast.open_phoenix(&SYMBOLS).unwrap();
    println!("open_phoenix: {} CU", units(&receipt));
    let trader = ballast.trader();
    assert_eq!(
        ballast
            .fork
            .phoenix()
            .trader(trader.address)
            .unwrap()
            .authority,
        ballast.account
    );
    let state = ballast.state();
    let kamino = state.venue::<KaminoConfig>().unwrap();
    assert_eq!(Address::new_from_array(kamino.obligation), obligation);
    let phoenix = state.venue::<PhoenixConfig>().unwrap();
    assert_eq!(
        Address::new_from_array(phoenix.trader_account),
        trader.address
    );

    // Each venue opens once.
    for (tag, result) in [
        (
            Tag::OpenKamino,
            ballast.send(Tag::OpenKamino, &Places::new(), &[]),
        ),
        (
            Tag::OpenPhoenix,
            ballast.send(Tag::OpenPhoenix, &Places::new(), &[]),
        ),
    ] {
        let (error, logs) = refused(result);
        assert_eq!(
            error,
            code(BallastError::VenueAlreadyOpen),
            "{}: {logs:#?}",
            tag.name()
        );
    }
}

/// The owner's collateral and debt through the program's CPIs into klend: JLP deposited and
/// withdrawn, USDC borrowed and repaid, each with the reserves and the obligation refreshed
/// before and after.
///
/// Threat: T-24.
#[test]
#[ignore = "needs the mainnet snapshot and the SBF build: make fork-test"]
pub(crate) fn collateral_and_debt_move_through_kamino() {
    let mut ballast = Ballast::opened("lifecycle: kamino");
    let jlp = ballast
        .places
        .get("collateral_liquidity_mint")
        .unwrap()
        .to_bytes();
    let usdc = ballast
        .places
        .get("debt_liquidity_mint")
        .unwrap()
        .to_bytes();
    let obligation = ballast
        .fork
        .kamino()
        .obligation(ballast.places.get("obligation").unwrap())
        .unwrap();
    ballast.fund(&jlp, COLLATERAL);

    let receipt = ballast
        .send(Tag::DepositCollateral, &Places::new(), &amount(COLLATERAL))
        .unwrap();
    println!("deposit_collateral: {} CU", units(&receipt));
    assert_eq!(ballast.balance(&jlp), 0);
    let health = ballast.fork.kamino().health(&obligation).unwrap();
    assert!(health.collateral_value_sf > 0, "{health:?}");
    assert_eq!(health.usdc_debt, 0);

    // A tenth of what the collateral is worth, well under the cap of half of it.
    let worth = dollars(health.collateral_value_sf);
    let borrowed = worth / 10 * TOKEN;
    let receipt = ballast
        .send(Tag::Borrow, &Places::new(), &amount(borrowed))
        .unwrap();
    println!("borrow: {} CU", units(&receipt));
    assert_eq!(ballast.balance(&usdc), borrowed);
    let health = ballast.fork.kamino().health(&obligation).unwrap();
    assert!(health.usdc_debt >= borrowed, "{health:?}");

    // Past the borrow cap of half the collateral: the program refuses, after klend lent it.
    let (error, logs) =
        refused(ballast.send(Tag::Borrow, &Places::new(), &amount(worth / 2 * TOKEN)));
    assert_eq!(error, code(BallastError::AboveBorrowCap), "{logs:#?}");
    assert_eq!(ballast.balance(&usdc), borrowed);

    let receipt = ballast
        .send(Tag::Repay, &Places::new(), &amount(borrowed / 2))
        .unwrap();
    println!("repay: {} CU", units(&receipt));
    assert_eq!(ballast.balance(&usdc), borrowed - borrowed / 2);

    // All of it: what is left, with the interest since the borrow, which the account covers.
    ballast.fund(&usdc, borrowed);
    let receipt = ballast
        .send(Tag::Repay, &Places::new(), &amount(u64::MAX))
        .unwrap();
    println!("repay all: {} CU", units(&receipt));
    let health = ballast.fork.kamino().health(&obligation).unwrap();
    assert_eq!(health.usdc_debt, 0, "{health:?}");

    let receipt = ballast
        .send(
            Tag::WithdrawCollateral,
            &Places::new(),
            &amount(COLLATERAL / 2),
        )
        .unwrap();
    println!("withdraw_collateral: {} CU", units(&receipt));
    assert_eq!(ballast.balance(&jlp), COLLATERAL / 2);

    // All of it: klend closes the obligation, and the owner can open the venue again.
    let receipt = ballast
        .send(Tag::WithdrawCollateral, &Places::new(), &amount(u64::MAX))
        .unwrap();
    println!("withdraw_collateral all: {} CU", units(&receipt));
    assert!(
        ballast.balance(&jlp) >= COLLATERAL - 1,
        "{}",
        ballast.balance(&jlp)
    );
    let receipt = ballast.send(Tag::OpenKamino, &Places::new(), &[]).unwrap();
    println!("open_kamino again: {} CU", units(&receipt));
    ballast
        .fork
        .kamino()
        .obligation(obligation.address)
        .unwrap();
}

/// Kamino's scaled dollars (`_sf`, times 2^60) in whole dollars, rounded down.
fn dollars(value_sf: u128) -> u64 {
    u64::try_from(value_sf >> 60).unwrap()
}

/// SPL Token's error for closing a token account that still holds tokens
/// (`TokenError::NonNativeHasBalance`).
const HOLDS_TOKENS: u32 = 11;
/// A SOL in lamports.
const SOL: u64 = 1_000_000_000;

/// The owner takes tokens, a token account's rent and the account's spare lamports out, and
/// each move emits its event.
///
/// Threat: T-73.
#[test]
#[ignore = "needs the mainnet snapshot and the SBF build: make fork-test"]
pub(crate) fn the_owner_takes_tokens_rent_and_lamports_out() {
    let mut ballast = Ballast::opened("lifecycle: tokens");
    let owner = ballast.owner.pubkey();
    let usdc = address(&USDC_MINT);
    let source = ballast.fund(&USDC_MINT, 100 * TOKEN);
    let destination = ballast.fork.set_token_balance(&owner, &usdc, 0).unwrap();
    let to_owner = Places::new()
        .with("source", source)
        .with("destination", destination);

    let receipt = ballast
        .send(Tag::WithdrawTokens, &to_owner, &amount(40 * TOKEN))
        .unwrap();
    println!("withdraw_tokens: {} CU", units(&receipt));
    let moved: FundsMoved = ballast.emitted(&receipt);
    assert_eq!(moved.operation, FundsOperation::WithdrawTokens as u8);
    assert_eq!(moved.mint, USDC_MINT);
    assert_eq!(moved.amount.get(), 40 * TOKEN);
    assert_eq!(ballast.balance(&USDC_MINT), 60 * TOKEN);
    assert_eq!(
        ballast.fork.token_balance(&owner, &usdc).unwrap(),
        40 * TOKEN
    );

    // Only to the owner: a token account of anyone else is refused.
    let stranger = keypair("lifecycle: tokens: stranger").pubkey();
    let theirs = ballast.fork.set_token_balance(&stranger, &usdc, 0).unwrap();
    let (error, logs) = refused(ballast.send(
        Tag::WithdrawTokens,
        &to_owner.clone().with("destination", theirs),
        &amount(TOKEN),
    ));
    assert_eq!(error, code(BallastError::WrongTokenAccount), "{logs:#?}");

    // All of it, then all of nothing.
    let receipt = ballast
        .send(Tag::WithdrawTokens, &to_owner, &amount(u64::MAX))
        .unwrap();
    assert_eq!(
        ballast.emitted::<FundsMoved>(&receipt).amount.get(),
        60 * TOKEN
    );
    assert_eq!(ballast.balance(&USDC_MINT), 0);
    assert_eq!(
        ballast.fork.token_balance(&owner, &usdc).unwrap(),
        100 * TOKEN
    );
    let (error, logs) = refused(ballast.send(Tag::WithdrawTokens, &to_owner, &amount(u64::MAX)));
    assert_eq!(error, code(BallastError::ZeroAmount), "{logs:#?}");

    // The empty token account's rent goes to the owner, who paid it.
    let rent = ballast.lamports(&source);
    let before = ballast.lamports(&owner);
    let closed = Places::new().with("token_account", source);
    let receipt = ballast.send(Tag::CloseTokenAccount, &closed, &[]).unwrap();
    println!("close_token_account: {} CU", units(&receipt));
    let moved: FundsMoved = ballast.emitted(&receipt);
    assert_eq!(moved.operation, FundsOperation::CloseTokenAccount as u8);
    assert_eq!((moved.mint, moved.amount.get()), (USDC_MINT, rent));
    assert_eq!(ballast.lamports(&source), 0);
    // The owner pays the transaction's fee.
    assert_eq!(ballast.lamports(&owner), before + rent - receipt.fee);

    // SPL Token closes no account that still holds tokens.
    let held = ballast.fund(&PHOENIX_USDC_MINT, TOKEN);
    let (error, logs) = refused(ballast.send(
        Tag::CloseTokenAccount,
        &Places::new().with("token_account", held),
        &[],
    ));
    assert_eq!(error, HOLDS_TOKENS, "{logs:#?}");

    // Anyone may send the account lamports; the owner takes all above its rent.
    let sender = keypair("lifecycle: tokens: sender");
    ballast
        .fork
        .set_account(sender.pubkey(), wallet(SOL))
        .unwrap();
    let sent = SOL / 4;
    ballast
        .fork
        .send_signed(
            &[transfer(sender.pubkey(), ballast.account, sent)],
            &[&sender],
        )
        .unwrap();
    let minimum = ballast
        .fork
        .svm()
        .minimum_balance_for_rent_exemption(BallastAccount::LEN);
    assert_eq!(ballast.lamports(&ballast.account), minimum + sent);
    let before = ballast.lamports(&owner);
    let receipt = ballast
        .send(Tag::WithdrawLamports, &Places::new(), &[])
        .unwrap();
    println!("withdraw_lamports: {} CU", units(&receipt));
    let moved: FundsMoved = ballast.emitted(&receipt);
    assert_eq!(moved.operation, FundsOperation::WithdrawLamports as u8);
    assert_eq!((moved.mint, moved.amount.get()), ([0; 32], sent));
    assert_eq!(ballast.lamports(&ballast.account), minimum);
    assert_eq!(ballast.lamports(&owner), before + sent - receipt.fee);
    let (error, logs) = refused(ballast.send(Tag::WithdrawLamports, &Places::new(), &[]));
    assert_eq!(error, code(BallastError::ZeroAmount), "{logs:#?}");
}

/// Settings that lower the risk apply at once, riskier ones after the delay, each change
/// emitted as `SettingsChanged` with its sequence number.
///
/// Threat: T-73.
#[test]
#[ignore = "needs the mainnet snapshot and the SBF build: make fork-test"]
pub(crate) fn safer_settings_apply_at_once_and_riskier_ones_after_the_delay() {
    let mut ballast = Ballast::new("lifecycle: settings");
    let receipt = ballast.create(&settings()).unwrap();
    let created: SettingsChanged = ballast.emitted(&receipt);
    assert_eq!(created.header.seq.get(), 1);
    assert_eq!(created.change, SettingsChange::Created as u8);
    assert_eq!(created.settings, settings());

    // A lower borrow cap is safer: in force at once.
    let safer = SettingsData {
        borrow_cap_ltv: 4_000.into(),
        ..settings()
    };
    let receipt = ballast
        .send(
            Tag::UpdateSettings,
            &Places::new(),
            bytemuck::bytes_of(&safer),
        )
        .unwrap();
    println!("update_settings, applied: {} CU", units(&receipt));
    let applied: SettingsChanged = ballast.emitted(&receipt);
    assert_eq!(applied.change, SettingsChange::Applied as u8);
    assert_eq!(applied.settings, safer);
    assert_eq!(ballast.state().settings, safer);

    // Only the owner changes them.
    let stranger = keypair("lifecycle: settings: stranger");
    let theirs = ballast.instruction(
        Tag::UpdateSettings,
        &Places::new().with("owner", stranger.pubkey()),
        bytemuck::bytes_of(&settings()),
    );
    let (error, logs) = refused(ballast.fork.send_signed(&[theirs], &[&stranger]));
    assert_eq!(error, code(BallastError::NotTheOwner), "{logs:#?}");

    // Back to the cap of half: riskier, so it waits.
    let now = ballast.fork.clock().unix_timestamp;
    let due = now + SETTINGS_DELAY_SECONDS;
    let receipt = ballast
        .send(
            Tag::UpdateSettings,
            &Places::new(),
            bytemuck::bytes_of(&settings()),
        )
        .unwrap();
    println!("update_settings, scheduled: {} CU", units(&receipt));
    let scheduled: SettingsChanged = ballast.emitted(&receipt);
    assert_eq!(scheduled.change, SettingsChange::Scheduled as u8);
    assert_eq!(scheduled.effective_at.get(), due);
    let state = ballast.state();
    assert_eq!(state.settings, safer);
    assert_eq!(state.pending.get(), Some((settings(), due)));

    // Anyone may apply them, once the delay is over.
    let (error, logs) = refused(ballast.send_unsigned(Tag::ApplySettings));
    assert_eq!(error, code(BallastError::SettingsNotDue), "{logs:#?}");
    let delay = Duration::from_secs(u64::try_from(SETTINGS_DELAY_SECONDS).unwrap());
    ballast.fork.warp(delay).unwrap();
    let receipt = ballast.send_unsigned(Tag::ApplySettings).unwrap();
    println!("apply_settings: {} CU", units(&receipt));
    let after: SettingsChanged = ballast.emitted(&receipt);
    assert_eq!(after.change, SettingsChange::AppliedAfterDelay as u8);
    assert_eq!(after.effective_at.get(), due);
    let state = ballast.state();
    assert_eq!(state.settings, settings());
    assert_eq!(state.pending.get(), None);
    assert_eq!(
        state.event_count.get(),
        4,
        "one event per change, none missed"
    );

    let (error, logs) = refused(ballast.send_unsigned(Tag::ApplySettings));
    assert_eq!(error, code(BallastError::NoPendingSettings), "{logs:#?}");
}

/// A System program transfer of `lamports` from `from` to `to`: instruction 2, then the
/// amount.
pub(crate) fn transfer(from: Address, to: Address, lamports: u64) -> Instruction {
    let mut data = 2_u32.to_le_bytes().to_vec();
    data.extend_from_slice(&lamports.to_le_bytes());
    Instruction {
        program_id: Address::default(),
        accounts: vec![AccountMeta::new(from, true), AccountMeta::new(to, false)],
        data,
    }
}
