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
//! [`owner`] is not an instruction either: it checks what every owner instruction's accounts
//! begin and end with. Nor are [`lending`] and [`trading`]: the operations on the lending
//! venue, and on the trading venue, run there. Nor is [`autopilot`]: what the autopilot's
//! permissionless instructions share runs there. Nor is [`repayment`]: `repay_lending` and
//! `return_excess` run there.

pub mod apply_settings;
pub mod autopilot;
pub mod borrow;
pub mod cancel_orders;
pub mod claim_margin;
pub mod close_token_account;
pub mod create_account;
pub mod deposit_collateral;
pub mod deposit_margin;
pub mod event;
pub mod finish_withdrawal;
pub mod lending;
pub mod open_kamino;
pub mod open_phoenix;
pub mod owner;
pub mod place_order;
pub mod reduce_position;
pub mod reduce_trading;
pub mod repay;
pub mod repay_lending;
pub mod repayment;
pub mod return_excess;
pub mod top_up_trading;
pub mod trading;
pub mod update_settings;
pub mod withdraw_collateral;
pub mod withdraw_lamports;
pub mod withdraw_margin;
pub mod withdraw_tokens;
