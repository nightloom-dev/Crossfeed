//! Kamino Lend: the lending venue. Collateral and debt live in one obligation owned by the
//! Ballast account's PDA.
//!
//! The adapter is written against klend `v1.28.0` (`686913e`), the release deployed on mainnet
//! (`docs/research/kamino-jupiter.md`, section 1). It uses only the instructions klend lets
//! another program call: the refreshes, which check no signer, and the `_v2` operations, which
//! check freshness instead of inspecting the transaction (section 3).
//!
//! - [`config`]: what the account pins when the venue is opened, and what it reads instead;
//! - [`encode`]: klend's instructions as plain bytes, compared with `klend-interface` in tests;
//! - [`reserve`], [`obligation`] and [`market`]: klend's accounts read in place, and the
//!   obligation's health in the scale of `ballast-math`;
//! - [`accounts`]: the checks of the accounts each operation is given;
//! - [`cpi`]: the calls into klend, signed by the PDA;
//! - [`decision`]: the lending health an autopilot decision reads, in base units of USDC;
//! - [`ops`]: the lending role's operations, each in the three steps below;
//! - [`protect`]: the lending venue as an autopilot instruction holds it, from its decision's
//!   read to its action;
//! - [`error`]: the adapter's error codes.
//!
//! An operation goes in three steps: refresh the reserves and the obligation in the current
//! slot, run the operation, refresh again and read the obligation. klend checks the first
//! refresh itself; Ballast checks the second before it trusts the obligation's values.

use pinocchio::pubkey::Pubkey;
use pinocchio_pubkey::pubkey;

pub mod accounts;
pub mod config;
pub mod cpi;
pub mod decision;
pub mod encode;
pub mod error;
mod last_update;
pub mod market;
pub mod obligation;
pub mod ops;
pub mod protect;
pub mod reserve;
#[cfg(test)]
mod test_accounts;

pub use config::KaminoConfig;
pub use error::KaminoError;
pub use last_update::{LastUpdate, PriceChecks};

/// The Kamino Lend program (klend).
pub const KLEND_PROGRAM_ID: Pubkey = pubkey!("KLend2g3cP87fffoy8q1mQqGKjrxjC8boSyAYavgmjD");
/// Kamino Farms, which klend calls to track an obligation's deposits and borrows in a reserve's
/// farm.
pub const FARMS_PROGRAM_ID: Pubkey = pubkey!("FarmsPZpWu9i7Kky8tPN37rs2TpmMrAZrC7S7vJa91Hr");
/// SPL Token, the token program of JLP and USDC.
pub const TOKEN_PROGRAM_ID: Pubkey = pubkey!("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA");
/// The System Program, which klend calls to create accounts.
pub const SYSTEM_PROGRAM_ID: Pubkey = pubkey!("11111111111111111111111111111111");
/// The rent sysvar, which klend's account-creating instructions take.
pub const SYSVAR_RENT_ID: Pubkey = pubkey!("SysvarRent111111111111111111111111111111111");
/// The instructions sysvar, which klend's operations take; the `_v2` ones do not read it.
pub const SYSVAR_INSTRUCTIONS_ID: Pubkey = pubkey!("Sysvar1nstructions1111111111111111111111111");

/// Kamino's JLP market: the lending market the venue is opened in.
pub const JLP_MARKET: Pubkey = pubkey!("DxXdAyU3kCjnyggvHmY5nAwg5cRbbmdyX3npfDMjjMek");
/// The JLP reserve of [`JLP_MARKET`]: where the collateral goes.
pub const JLP_RESERVE: Pubkey = pubkey!("DdTmCCjv7zHRD1hJv3E8bpnSEQBzdKkzB1j9ApXX5QoP");
/// The USDC reserve of [`JLP_MARKET`]: where the debt comes from.
pub const USDC_RESERVE: Pubkey = pubkey!("Ga4rZytCpq1unD4DbEJ5bkHeUz9g3oh9AAFEi6vSauXp");

/// A key klend reads as "none": all zero bytes, the System Program's address.
const NO_KEY: Pubkey = [0; 32];

/// The farms of a reserve an obligation takes part in (klend's `ReserveFarmKind`). Its value
/// is the `mode` argument of klend's farm instructions.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[repr(u8)]
pub enum FarmKind {
    /// The farm that rewards deposits: the collateral reserve's.
    Collateral = 0,
    /// The farm that rewards borrows: the debt reserve's.
    Debt = 1,
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The key `klend-interface` names, as plain bytes.
    fn bytes(key: &impl AsRef<[u8]>) -> Pubkey {
        key.as_ref().try_into().unwrap()
    }

    /// The address book of the research note, which records the JLP market's accounts.
    const RESEARCH: &str = include_str!("../../../../../docs/research/kamino-jupiter.md");

    /// The research note's address book line that starts with `| what |`.
    fn address_book_line(what: &str) -> &'static str {
        RESEARCH
            .lines()
            .find(|line| line.starts_with(&format!("| {what} |")))
            .unwrap()
    }

    #[test]
    fn program_ids_are_klend_interfaces() {
        assert_eq!(KLEND_PROGRAM_ID, bytes(&klend_interface::KLEND_PROGRAM_ID));
        assert_eq!(FARMS_PROGRAM_ID, bytes(&klend_interface::FARMS_PROGRAM_ID));
        assert_eq!(TOKEN_PROGRAM_ID, bytes(&klend_interface::TOKEN_PROGRAM_ID));
        assert_eq!(
            SYSTEM_PROGRAM_ID,
            bytes(&klend_interface::SYSTEM_PROGRAM_ID)
        );
        assert_eq!(SYSVAR_RENT_ID, bytes(&klend_interface::SYSVAR_RENT_ID));
        assert_eq!(
            SYSVAR_INSTRUCTIONS_ID,
            bytes(&klend_interface::SYSVAR_INSTRUCTIONS_ID)
        );
        assert_eq!(SYSTEM_PROGRAM_ID, NO_KEY);
    }

    #[test]
    fn market_and_reserves_are_the_research_notes() {
        let base58 = |key: &Pubkey| bytes_to_base58(*key);
        let market = address_book_line("JLP market / market authority");
        assert!(
            market.contains(&format!("`{}`", base58(&JLP_MARKET))),
            "{market}"
        );
        let reserves = address_book_line("JLP reserve / USDC reserve");
        assert!(
            reserves.contains(&format!(
                "`{}` / `{}`",
                base58(&JLP_RESERVE),
                base58(&USDC_RESERVE)
            )),
            "{reserves}"
        );
        let programs = address_book_line("Kamino Lend program");
        assert!(programs.contains(&base58(&KLEND_PROGRAM_ID)), "{programs}");
    }

    #[test]
    fn farm_kinds_are_klends_modes() {
        assert_eq!((FarmKind::Collateral as u8, FarmKind::Debt as u8), (0, 1));
    }

    /// Writes `key` in base58 with the Display of `klend-interface`'s key type.
    pub(super) fn bytes_to_base58(key: Pubkey) -> String {
        interface_key(key).to_string()
    }

    /// `key` as `klend-interface`'s key type, which the tests cannot name.
    pub(super) fn interface_key(
        key: Pubkey,
    ) -> impl core::fmt::Display + Copy + PartialEq + core::fmt::Debug {
        same_type(klend_interface::KLEND_PROGRAM_ID, bytemuck::cast(key))
    }

    const fn same_type<T: Copy>(_: T, value: T) -> T {
        value
    }
}
