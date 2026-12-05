//! Remedies sent together in one transaction (threat model T-28). The guard lets a keeper
//! batch the program's permissionless instructions, for one account or several (ADR 0009,
//! `guard::allowed`). Each remedy reads, decides and checks by itself, so two in a transaction
//! are two decisions, the second on what the first left.
//!
//! - For one account, a remedy reaches its target, and the second, of whatever kind, finds
//!   nothing to do: it refuses, and the transaction fails whole, the first remedy undone with
//!   it. Nothing moves twice and nothing moves back.
//! - For two accounts, each remedy reads and moves its own account's venues: both land.

use ballast_fork::{ForkError, Instruction, Receipt, Signer as _};
use ballast_program::error::BallastError;
use ballast_program::events::Protected;
use ballast_program::instruction::Tag;
use solana_instruction::error::InstructionError;
use solana_transaction_error::TransactionError;

use crate::account::{Ballast, compute_limit, compute_price, settings};
use crate::autopilot::{FAR_FROM_THE_CAP, Plan, SOL_RALLY, decided, follow, keeper, set_up};
use crate::capabilities::Holdings;
use crate::client::{Places, TOKEN, code, decode, events};

/// Where the transaction a keeper sends puts its first instruction: after the compute
/// budget's two.
const FIRST: u8 = 2;

/// An account like [`FAR_FROM_THE_CAP`] at 1.2 times its size: the same rally takes it below
/// the trading band's minimum, and its top-up is larger, which tells the two accounts' apart.
const LARGER: Plan = Plan {
    debt: 2_400 * TOKEN,
    margin: 2_400 * TOKEN,
    shorts: &[("SOL", 12_000 * TOKEN)],
};

/// `ballast`'s remedy `tag`, called by the [`keeper`].
fn remedy(ballast: &Ballast, tag: Tag) -> Instruction {
    let caller = Places::new().with("caller", keeper().pubkey());
    ballast.instruction(tag, &caller, &[])
}

/// Sends `instructions` in one transaction as a keeper batches them (ADR 0012): the compute
/// budget first, with the keepers' lookup table. Not measured against any one instruction's
/// budget: the transaction's cost is theirs together, and two remedies log more than the
/// runtime keeps.
fn send_batch(ballast: &mut Ballast, instructions: Vec<Instruction>) -> Result<Receipt, ForkError> {
    let keeper = keeper();
    ballast.fund_keeper(&keeper);
    let mut sent = vec![compute_limit(), compute_price()];
    sent.extend(instructions);
    let table = [ballast.table.clone()];
    ballast.fork.send_versioned(&keeper, &sent, &[], &table)
}

/// The instruction a transaction failed at, by its place in the transaction, with its code
/// and the transaction's logs.
fn failed_at(sent: Result<Receipt, ForkError>) -> (u8, u32, Vec<String>) {
    match sent {
        Err(ForkError::Transaction {
            error: TransactionError::InstructionError(index, InstructionError::Custom(code)),
            logs,
        }) => (index, code, logs),
        other => panic!("expected the transaction to fail with a code, got {other:?}"),
    }
}

/// Threat: T-28.
#[test]
#[ignore = "needs the mainnet snapshot and the SBF build: make fork-test"]
fn a_second_remedy_for_one_account_finds_nothing_and_undoes_the_first() {
    let mut ballast = set_up("batched: one account", &FAR_FROM_THE_CAP);
    let keeper = keeper();
    // SOL up 10%: the rule tops up (`a_rally_tops_up_the_hedge_with_a_borrow`).
    ballast
        .fork
        .phoenix()
        .scale_mark_price("SOL", SOL_RALLY)
        .unwrap();
    let before = Holdings::of(&mut ballast);

    for second in [
        Tag::TopUpTrading,
        Tag::RepayLending,
        Tag::ReturnExcess,
        Tag::ReduceTrading,
    ] {
        let sent = vec![
            remedy(&ballast, Tag::TopUpTrading),
            remedy(&ballast, second),
        ];
        let (index, error, logs) = failed_at(send_batch(&mut ballast, sent));
        assert_eq!(
            (index, error),
            (FIRST + 1, code(BallastError::NotTriggered)),
            "{}: {logs:#?}",
            second.name()
        );
        assert_eq!(Holdings::of(&mut ballast), before, "{}", second.name());
    }

    // Alone, the top-up lands, once.
    ballast
        .send_as(&keeper, Tag::TopUpTrading, &Places::new())
        .unwrap();
    assert!(Holdings::of(&mut ballast).margin > before.margin);
}

/// Threat: T-28.
#[test]
#[ignore = "needs the mainnet snapshot and the SBF build: make fork-test"]
fn remedies_for_two_accounts_land_in_one_transaction() {
    let mut ballast = set_up("batched: first", &FAR_FROM_THE_CAP);
    let mut other = ballast.beside("batched: second", &settings());
    ballast.acting_as(&mut other, |account| follow(account, &LARGER));
    ballast
        .fork
        .phoenix()
        .scale_mark_price("SOL", SOL_RALLY)
        .unwrap();
    let first_before = Holdings::of(&mut ballast);
    let second_before = ballast.acting_as(&mut other, Holdings::of);

    let sent = vec![
        remedy(&ballast, Tag::TopUpTrading),
        ballast.acting_as(&mut other, |account| remedy(account, Tag::TopUpTrading)),
    ];
    let receipt = send_batch(&mut ballast, sent).unwrap();
    println!(
        "two top-ups in one transaction: {} CU, {} bytes",
        receipt.compute_units, receipt.size
    );

    // One `Protected` for each account, in the order of their remedies, each on its own
    // account's reading and next in its own account's events.
    let emitted = events(&receipt);
    let [first, second] = emitted.as_slice() else {
        panic!("expected two events, got {}: {emitted:?}", emitted.len());
    };
    let first: Protected = decode(first, ballast.account, first_before.events + 1);
    let second: Protected = ballast.acting_as(&mut other, |account| {
        decode(second, account.account, second_before.events + 1)
    });
    for protected in [&first, &second] {
        assert_eq!(protected.remedy, Tag::TopUpTrading as u8);
        assert_eq!(protected.caller, keeper().pubkey().to_bytes());
        assert!(
            matches!(
                decided(&protected.before, &settings()),
                ballast_math::Action::TopUpTrading { .. }
            ),
            "{protected:#?}"
        );
    }

    // Each account's top-up moved its own money: Kamino lent each the amount its event
    // names, and each trader took it. The larger account's top-up is the larger.
    assert!(second.amount.get() > first.amount.get());
    let first_after = Holdings::of(&mut ballast);
    let second_after = ballast.acting_as(&mut other, Holdings::of);
    for (protected, before, after) in [
        (&first, &first_before, &first_after),
        (&second, &second_before, &second_after),
    ] {
        let topped_up = protected.amount.get();
        assert!(topped_up > 0);
        assert!(after.debt >= before.debt + topped_up);
        assert_eq!(
            after.margin,
            before.margin + i64::try_from(topped_up).unwrap()
        );
    }
}
