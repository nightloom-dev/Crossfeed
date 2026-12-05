//! Ballast's SBF build on the fork (P-3.6): the program as mainnet will run it, deployed beside
//! the venues' mainnet binaries. Its CPIs reach the real programs, its account's address signs
//! them through the program's seeds, and the views it reads come back as return data.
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
//! the autopilot and one with it off (plan 3.6).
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
mod budget;
mod client;
mod lifecycle;
mod scenarios;
mod trading;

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
