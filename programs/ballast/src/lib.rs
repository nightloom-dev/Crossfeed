//! The Ballast on-chain program.
//!
//! One account per owner holds the owner's Kamino obligation and Phoenix trader account
//! through its PDA. The owner moves money with owner instructions; anyone may call the
//! protection instructions, which only reduce risk and check their result
//! (`ballast-tech.md`, sections 2 and 5).
//!
//! - [`processor`] dispatches instruction data to a handler in [`instructions`];
//! - [`checked`] is the account-check layer every handler goes through;
//! - [`env`] is what handlers ask of the runtime, so the host tests can stand in for it;
//! - [`system`] and [`token`] are the System program's and SPL Token's instructions it sends;
//! - [`events`] are what each instruction records of what it did;
//! - [`envelope`] is what an owner instruction that can add risk checks after it acted;
//! - [`transaction`] reads the transaction's top-level instructions, and [`guard`] checks those
//!   around a remedy;
//! - [`state`] holds the program's own accounts in fixed layouts;
//! - [`venues`] holds one adapter per venue;
//! - [`error`] lists every failure with its stable code.
#![cfg_attr(not(test), no_std)]

mod buffer;
pub mod checked;
pub mod clock;
#[cfg(not(feature = "no-entrypoint"))]
mod entrypoint;
pub mod env;
pub mod envelope;
/// Off-chain, the library still builds as a `cdylib`, which needs a panic handler. With the
/// entrypoint, Pinocchio's allocator macro links `std` for it; without, this does the same.
/// The program's own code uses only `core`.
#[cfg(all(feature = "no-entrypoint", not(target_os = "solana")))]
mod link_std {
    extern crate std as _std;
}
pub mod error;
pub mod events;
pub mod guard;
pub mod instruction;
pub mod instructions;
pub mod processor;
pub mod state;
pub mod system;
pub mod token;
pub mod transaction;
pub mod venues;

// The program's address. A placeholder until the deploy key exists: nobody holds the key of
// this address, so nothing can be deployed there by mistake. Creating the deploy key is the
// human's step (`ballast-plan.md` section 7); the address changes here with it.
pinocchio_pubkey::declare_id!("HAxZYrQ5WtbvsoooEEYGDKY7q9oYLgmHpNnNcEkExXJp");
