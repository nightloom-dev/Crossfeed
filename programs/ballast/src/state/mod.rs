//! The program's own accounts and the stored forms of its data.
//!
//! Layouts are `#[repr(C)]` structs of byte arrays, read in place with `bytemuck`: no
//! alignment, no padding, no copies (ADR 0004). Each layout has a test that pins its offsets,
//! because clients and the indexer decode the same bytes.

mod account;
pub mod pod;
mod settings;
mod venue;

pub use account::{
    AutopilotWithdrawal, BallastAccount, DISCRIMINATOR, PdaSeeds, PendingSettings,
    PendingWithdrawal, SEED, VERSION,
};
pub use settings::{SETTINGS_DELAY_SECONDS, SettingsData};
pub use venue::{VENUE_CONFIG_LEN, VenueConfig, VenueKind, VenueRole, VenueSlot};

/// Valid settings for tests outside this module.
#[cfg(test)]
pub(crate) use settings::tests::sample as sample_settings;
