//! The program's events on its SBF build (ADR 0005; threat model T-73): each a call the program
//! makes to itself, signed by its event authority. What a call costs is in
//! `docs/reference/compute.md` (`budget.rs`): about 1,000 compute units an event.
//!
//! - Events are calls, not logs, so a node that keeps fewer bytes of a transaction's logs loses
//!   none of them. The remedies' transactions log close to the 10,000 bytes a validator keeps.
//! - Nobody else can send the event path: at the top level, the call is refused. Another
//!   program's call by CPI cannot sign for the event authority either, so it meets the same
//!   check; the fork deploys no such program.

use ballast_fork::{AccountMeta, Address, Instruction};
use ballast_program::error::BallastError;
use ballast_program::events::{AUTHORITY, TAG};
use ballast_program::instruction::Tag;

use crate::autopilot::{AT_THE_CAP, RALLY, keeper, protection, set_up, uncross};
use crate::client::{Places, TRUNCATED, code, events, program, refused};

/// Fewer bytes of logs than a remedy writes: its first few calls' lines.
const CUT: usize = 1_000;

/// `reduce_trading` at the borrow cap after a rally, which sends an order to each pinned market
/// and emits an event for each, then its `Protected`: once as a validator keeps its logs, and
/// once on a node that keeps only [`CUT`] bytes of them. The logs are cut, and the events are
/// all there, the same bytes.
///
/// Threat: T-73.
#[test]
#[ignore = "needs the mainnet snapshot and the SBF build: make fork-test"]
fn every_event_survives_logs_cut_short() {
    let mut ballast = set_up("events: logs cut short", &AT_THE_CAP);
    ballast.fork.phoenix().scale_mark_prices(RALLY).unwrap();
    uncross(&mut ballast);
    let before = ballast.fork.clone();
    let kept = ballast
        .send_as(&keeper(), Tag::ReduceTrading, &Places::new())
        .unwrap();
    assert!(!kept.logs.iter().any(|log| log == TRUNCATED));

    ballast.fork = before;
    ballast.fork.set_log_bytes_limit(Some(CUT));
    let cut = ballast
        .send_as(&keeper(), Tag::ReduceTrading, &Places::new())
        .unwrap();
    assert!(
        cut.logs.iter().any(|log| log == TRUNCATED),
        "{:#?}",
        cut.logs
    );
    assert!(cut.logs.len() < kept.logs.len());
    let (orders, protected) = protection(&ballast, &cut);
    // Each order's event, then `Protected`: every event the call emitted, decoded.
    assert_eq!(orders.len() + 1, events(&cut).len());
    assert_eq!(protected.remedy, Tag::ReduceTrading as u8);
    assert_eq!(events(&cut), events(&kept));
}

/// The event path, sent at the top level: without the event authority's signature, with
/// another signer in its place, and data that only begins like the tag. Each is refused.
///
/// Threat: T-73.
#[test]
#[ignore = "needs the mainnet snapshot and the SBF build: make fork-test"]
fn the_event_path_takes_no_call_but_the_programs_own() {
    let mut ballast = set_up("events: the path", &AT_THE_CAP);
    let authority = Address::new_from_array(AUTHORITY);
    let payer = ballast.fork.payer();
    let made_up = [TAG.as_slice(), &[7; 40]].concat();
    let mut like_the_tag = made_up.clone();
    like_the_tag[1] ^= 1;
    let cases = [
        (
            AccountMeta::new_readonly(authority, false),
            made_up.clone(),
            BallastError::MissingSignature,
        ),
        (
            AccountMeta::new_readonly(payer, true),
            made_up,
            BallastError::WrongAddress,
        ),
        (
            AccountMeta::new_readonly(authority, false),
            like_the_tag,
            BallastError::UnknownInstruction,
        ),
    ];
    for (account, data, error) in cases {
        let call = Instruction {
            program_id: program(),
            accounts: vec![account],
            data,
        };
        let (refusal, logs) = refused(ballast.fork.send(&[call]));
        assert_eq!(refusal, code(error), "{error:?}: {logs:#?}");
    }
}
