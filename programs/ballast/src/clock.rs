//! Time, behind a trait so instructions can be tested on the host.
//!
//! On-chain the time comes from the Clock sysvar ([`crate::env::Syscalls`]). Off-chain the
//! sysvar does not exist, and the host tests pass a fixed time instead.

use pinocchio::program_error::ProgramError;

/// The current slot and its Unix time.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Now {
    /// The current slot.
    pub slot: u64,
    /// The Unix time of the current slot, in seconds, as the cluster estimates it.
    pub unix_timestamp: i64,
}

/// Where an instruction reads the time.
pub trait Clock {
    /// The current slot and time.
    ///
    /// # Errors
    /// The time could not be read.
    fn now(&self) -> Result<Now, ProgramError>;
}
