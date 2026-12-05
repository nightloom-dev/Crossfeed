//! Ballast's SBF build on the fork (plan 2.6, 3.6): the program as mainnet will run it,
//! deployed beside the venues' mainnet binaries. Its CPIs reach the real programs, its
//! account's address signs them through the program's seeds, and the views it reads come
//! back as return data.
//!
//! `make fork-test` builds the program (`make sbf`) before it runs these. They read the build
//! from `target/deploy/ballast_program.so`, or from the file `BALLAST_PROGRAM_SO` names, and
//! need the mainnet snapshot like the other fork tests.
//!
//! They send each transaction as its sender's client builds it (`account.rs`), and the fork
//! refuses one larger than a packet carries. `budget.rs` holds each instruction to a ceiling of
//! compute units and writes what each costs into `docs/reference/compute.md`
//! (`make compute-reference`). With `--nocapture` they print what each instruction costs.
//!
//! `scenarios.rs` runs two accounts side by side through crashes and rallies, one protected by
//! the autopilot and one with it off (plan 3.6). `capabilities.rs` runs every instruction that
//! reaches Phoenix on a trader Phoenix froze or made reduce-only (T-41), and `outages.rs` the
//! owner's operations and the remedies on stale prices of either venue, on Phoenix's exchange
//! halted (C8) and on Kamino's USDC reserve lent out (T-44). `batched.rs` sends remedies
//! together in one transaction (T-28), `withdrawals.rs` pays a queued return after the market
//! moved (T-42), and `fills.rs` measures what a reduction's fill cost (T-27). `exit.rs` runs the
//! owner's whole exit, close-all's steps, and bounds the wait in Phoenix's queue (T-60), and
//! `full_queue.rs` runs every remedy behind a queue of 2,048 requests and every withdrawal
//! into a full one (T-42). `return_data.rs` shows the runtime clearing return data at each
//! invocation, which the program's reading of Hawkeye's views leans on (T-14), and
//! `klend_checks.rs` klend refusing each account the program leaves it to check (T-01, T-03).
//! `events.rs` keeps every event through logs cut short and refuses the event path to anyone
//! but the program (T-73).
//!
//! `sequences.rs` runs random sequences of the owner's instructions, the remedies and moves of
//! the world, every invariant the fork can see checked after each step, and the owner's whole
//! exit from where they lead (ADR 0011).
#![allow(
    clippy::unwrap_used,
    clippy::expect_used,
    clippy::panic,
    clippy::arithmetic_side_effects,
    clippy::indexing_slicing,
    missing_docs
)]

#[path = "../common/mod.rs"]
mod common;

mod account;
mod autopilot;
mod batched;
mod budget;
mod capabilities;
mod client;
mod events;
mod exit;
mod fills;
mod full_queue;
mod klend_checks;
mod lifecycle;
mod outages;
mod return_data;
mod rpc;
mod scenarios;
mod sequences;
mod trading;
mod withdrawals;

use std::path::PathBuf;
use std::sync::OnceLock;

use ballast_fork::Fork;

/// Names the file of the program's build, if not the default.
const PROGRAM_VAR: &str = "BALLAST_PROGRAM_SO";

/// The program's SBF build: the file [`PROGRAM_VAR`] names, or what `make sbf` writes.
fn program_path() -> PathBuf {
    std::env::var_os(PROGRAM_VAR).map_or_else(
        || PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../target/deploy/ballast_program.so"),
        PathBuf::from,
    )
}

/// A fresh fork with the program's build deployed at the program's address. The first call in
/// the test binary loads the snapshot and the build; later calls clone it.
pub(crate) fn deployed() -> Fork {
    static BASE: OnceLock<Fork> = OnceLock::new();
    BASE.get_or_init(|| {
        let path = program_path();
        let elf = std::fs::read(&path).unwrap_or_else(|error| {
            panic!(
                "{}: {error}. Build the program with `make sbf`, or name its build in {PROGRAM_VAR}",
                path.display()
            )
        });
        let mut fork = common::fork();
        fork.deploy(client::program(), &elf)
            .expect("the runtime loads the build");
        fork
    })
    .clone()
}
