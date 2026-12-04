//! Venue adapters: everything the program knows about one venue lives in its module.
//!
//! An adapter owns (ADR 0006):
//! - its configuration in the account's venue slot, a [`crate::state::VenueConfig`];
//! - the checks of the venue's accounts it is given;
//! - the venue's instructions, encoded as plain bytes apart from the CPI that sends them, so
//!   host tests compare them with the venue's own crates;
//! - reading the venue's health into the `ballast-math` types the decision rule takes;
//! - its error codes, in its own area.
//!
//! The core reaches a venue through the kind in the slot of its role: [`lending`] for the
//! lending venue, [`trading`] for the trading venue.

pub mod kamino;
pub mod lending;
pub mod phoenix;
pub mod trading;
