//! One module per instruction. Each handler runs the same steps, in this order
//! (`ballast-plan.md` section 2.2):
//!
//! 1. check the accounts, through [`crate::checked`];
//! 2. check the preconditions;
//! 3. act;
//! 4. read the accounts again after any CPI;
//! 5. check the postconditions;
//! 6. emit the event.
//!
//! Steps an instruction does not need are left out, never reordered. The event's accounts,
//! the event authority and this program, come last in every instruction that emits one
//! (ADR 0005).
//!
//! [`event`] is not an instruction for clients: it is the path this program's own events take.

pub mod apply_settings;
pub mod create_account;
pub mod event;
pub mod update_settings;
