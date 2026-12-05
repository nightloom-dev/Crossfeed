//! The runtime's return data, which the program reads Hawkeye's views from (review R12; threat
//! model T-14). The program copies a view's return data right after the view, and takes it
//! only from Hawkeye, with the view's own magic, version, length and asset id. What it leans
//! on here is the runtime: each invocation of a program starts with no return data, at the top
//! level and by CPI alike. So no call finds what an earlier one set, and a view that set
//! nothing could not pass off an earlier view's numbers as its own.

use ballast_fork::{AccountMeta, Address, Instruction, Receipt};
use ballast_program::instruction::Tag;
use ballast_program::venues::phoenix::address::USDC_MINT;

use crate::account::{Ballast, compute_limit};
use crate::client::{Places, TOKEN, amount, program};

/// The System program's `Transfer`, of `lamports` from `from` to `to`.
fn transfer(from: Address, to: Address, lamports: u64) -> Instruction {
    let mut data = 2_u32.to_le_bytes().to_vec();
    data.extend_from_slice(&lamports.to_le_bytes());
    Instruction {
        program_id: Address::default(),
        accounts: vec![AccountMeta::new(from, true), AccountMeta::new(to, false)],
        data,
    }
}

/// Where the runtime logged that `of` returned data, as an invocation of it ended.
fn returned_at(receipt: &Receipt, of: &Address) -> Vec<usize> {
    let returned = format!("Program return: {of} ");
    (0..receipt.logs.len())
        .filter(|&at| receipt.logs[at].starts_with(&returned))
        .collect()
}

/// A view sets the transaction's return data when it is the last instruction. Any instruction
/// after it, here a System program transfer of nothing, starts with none, and the transaction
/// ends with none.
///
/// Threat: T-14.
#[test]
#[ignore = "needs the mainnet snapshot and the SBF build: make fork-test"]
fn an_instruction_after_a_view_starts_with_no_return_data() {
    let mut ballast = Ballast::opened("return data: top level");
    let hawkeye = ballast.fork.address("phoenix_hawkeye").unwrap();
    let trader = ballast.trader().address;
    let view = ballast.fork.phoenix().margin_view(trader).unwrap();
    let payer = ballast.fork.payer();

    let alone = ballast
        .fork
        .simulate(&[compute_limit(), view.clone()])
        .unwrap();
    // The fork reports return data only when there is some.
    let (program, _) = alone.return_data.expect("the view sets return data");
    assert_eq!(program, hawkeye);

    let followed = ballast
        .fork
        .simulate(&[compute_limit(), view, transfer(payer, payer, 0)])
        .unwrap();
    assert_eq!(
        returned_at(&followed, &hawkeye).len(),
        1,
        "{:#?}",
        followed.logs
    );
    assert_eq!(followed.return_data, None);
}

/// Inside one instruction, by CPI: `withdraw_margin` reads Hawkeye's view of the trader after
/// Phoenix pays, then emits its event by a call to itself. The view returned data, and the
/// transaction ends with none: the call that emitted the event started without it.
///
/// Threat: T-14.
#[test]
#[ignore = "needs the mainnet snapshot and the SBF build: make fork-test"]
fn a_call_after_a_view_starts_with_no_return_data() {
    let mut ballast = Ballast::opened("return data: by CPI");
    let hawkeye = ballast.fork.address("phoenix_hawkeye").unwrap();
    ballast.fund(&USDC_MINT, 1_000 * TOKEN);
    ballast
        .send(Tag::DepositMargin, &Places::new(), &amount(1_000 * TOKEN))
        .unwrap();

    let receipt = ballast
        .send(Tag::WithdrawMargin, &Places::new(), &amount(100 * TOKEN))
        .unwrap();
    let returned = returned_at(&receipt, &hawkeye);
    let event = format!("Program {} invoke [2]", program());
    let emitted = (0..receipt.logs.len())
        .rfind(|&at| receipt.logs[at] == event)
        .expect("the program emits its event by a call to itself");
    assert!(
        returned.last().is_some_and(|&at| at < emitted),
        "Hawkeye's view returns data before the event: {:#?}",
        receipt.logs
    );
    let calls = receipt.inner_instructions.last().unwrap();
    assert!(calls.iter().any(|call| call.program == hawkeye));
    assert_eq!(calls.last().map(|call| call.program), Some(program()));
    assert_eq!(receipt.return_data, None);
}
