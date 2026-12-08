//! Phoenix's programs and the exchange accounts all traders share, as program constants.
//!
//! Invariant 6 (`docs/security/audit-package.md` section 4): the programs Ballast calls are
//! constants, and so is every account Phoenix keeps once for the whole exchange. Only what
//! differs between Ballast accounts (the trader account and the markets) is pinned per
//! account, in [`super::PhoenixConfig`]. The values are mainnet's: `docs/research/phoenix.md`
//! (sections 1.1 and 1.2) lists them, `phoenix-rise-ix` has the programs, the log authority,
//! the global configuration and the mints, and the derived ones are program addresses of
//! Eternal or Ember. The tests check all three, and the fork tests check them against the
//! mainnet snapshot.
//!
//! Phoenix passes its trader index and active trader buffer as groups of accounts that can
//! grow (`InitializeArena`). Today each group is one header account, and Ballast accepts
//! exactly that. A new arena needs a new version of this program: until then, every call
//! that names the groups fails rather than run with a list Ballast has not checked.

use pinocchio::pubkey::Pubkey;
use pinocchio_pubkey::pubkey;

/// Phoenix Eternal: the exchange. Traders, collateral, orders, risk and liquidations.
pub const ETERNAL: Pubkey = pubkey!("EtrnLzgbS7nMMy5fbD42kXiUzGg8XQzJ972Xtk1cjWih");
/// Hawkeye: read-only views of a trader's margin, returned as return data.
pub const HAWKEYE: Pubkey = pubkey!("RiSeVw3ZjNfsaXPRb4mgaqYaEEt41pNNJoDvVh7pgQj");
/// Ember: wraps USDC one for one into Phoenix's collateral token, and back.
pub const EMBER: Pubkey = pubkey!("EMBERpYNE6ehWmXymZZS2skiFmCa9V5dp14e1iduM5qy");
/// The SPL Token program, which holds both mints.
pub const SPL_TOKEN: Pubkey = pubkey!("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA");
/// The System program, which creates the trader account.
pub const SYSTEM_PROGRAM: Pubkey = pubkey!("11111111111111111111111111111111");

/// Eternal's log authority, its program address of `["log"]`, which every Eternal
/// instruction names.
pub const LOG_AUTHORITY: Pubkey = pubkey!("GdxfTLSsdSY37G6fZoYtdGDSfgFnbT2EmRpuePZxWShS");
/// The exchange's global configuration, Eternal's program address of `["global"]`.
pub const GLOBAL_CONFIG: Pubkey = pubkey!("2zskx2iyCvb6Stg7RBZkt1f6MrF4dpYtMG3yMvKwqtUZ");
/// The perp asset map: every market's parameters and mark price.
pub const PERP_ASSET_MAP: Pubkey = pubkey!("2nHGAaEw3D5dd4hVueaUNoygkQFmoeKqRQWnSPqSMFUC");
/// The header of the global trader index, the only account of its group today.
pub const GLOBAL_TRADER_INDEX: Pubkey = pubkey!("HCrPXLByGqRh2szQi3gj7oRdRVBNi1gccAyn4CQCT3HK");
/// The header of the active trader buffer, the only account of its group today.
pub const ACTIVE_TRADER_BUFFER: Pubkey = pubkey!("2U32rSzzrQS3eVmGHsnbw5kcqKF3wQXpHGd3hMq5YJok");
/// The withdraw queue: withdrawals beyond the exchange's budget wait here.
pub const WITHDRAW_QUEUE: Pubkey = pubkey!("3c3NTwpg7yW91FxijkHBXwVH1xUifun3Z8TC5eW5Si3K");
/// The token account holding every trader's collateral: Eternal's program address of
/// `["vault", PHOENIX_USDC_MINT]`.
pub const GLOBAL_VAULT: Pubkey = pubkey!("csZXgw2G58hbiWc9ndxaxrQVYVvqdXgQzYLuznEzHJu");

/// Phoenix's collateral token, which Ember mints one for one for USDC. Its smallest unit
/// is one quote lot.
pub const PHOENIX_USDC_MINT: Pubkey = pubkey!("PhUsd11YkbjSaWjFncfAAmatntsjx3MgDR9B6g1ks3A");
/// USDC.
pub const USDC_MINT: Pubkey = pubkey!("EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v");
/// Ember's state: its program address of `[ETERNAL, "state"]`.
pub const EMBER_STATE: Pubkey = pubkey!("6ur7v6AXNpnHeEb6xuk7PyezvZ1i5GrgYyWZkNCpzbRz");
/// The token account holding the USDC behind Phoenix's collateral token: Ember's program
/// address of `[ETERNAL, "vault"]`.
pub const EMBER_VAULT: Pubkey = pubkey!("FKcEb4TdPDTRuMnQDpSEPQBcrm15S73xiUD6Qf8ZLUkq");

/// First seed of a trader account's address. The full seeds are `[TRADER_SEED, authority,
/// [TRADER_PDA_INDEX, TRADER_SUBACCOUNT]]`, under [`ETERNAL`].
pub const TRADER_SEED: &[u8] = b"trader";
/// First seed of a market's splines address. The full seeds are `[SPLINE_SEED, order book]`,
/// under [`ETERNAL`].
pub const SPLINE_SEED: &[u8] = b"spline";
/// Phoenix activates only a wallet's first cross-margin account: PDA index 0...
pub const TRADER_PDA_INDEX: u8 = 0;
/// ...and subaccount 0.
pub const TRADER_SUBACCOUNT: u8 = 0;
/// Positions the trader account has room for. Phoenix's onboarding accepts 32 to 128;
/// 32 is the cheapest in rent (1,520 bytes) and far more than the markets a Ballast
/// account pins ([`super::MAX_MARKETS`]).
pub const MAX_POSITIONS: u64 = 32;

#[cfg(test)]
mod tests {
    use phoenix_rise_ix::constants as crate_constants;
    use pinocchio_pubkey::derive_address_const;

    use super::*;

    /// Phoenix's own constants, checked to be mainnet's: the crate picks mainnet or beta by
    /// the `PHOENIX_ENV` variable.
    fn mainnet() {
        assert_eq!(
            crate_constants::phoenix_program_id(),
            crate_constants::PROD_PHOENIX_PROGRAM_ID,
            "PHOENIX_ENV selects the beta deployment"
        );
    }

    #[test]
    fn the_programs_are_phoenixs() {
        assert_eq!(ETERNAL, crate_constants::PROD_PHOENIX_PROGRAM_ID.to_bytes());
        assert_eq!(HAWKEYE, phoenix_rise_ix::HAWKEYE_PROGRAM_ID.to_bytes());
        assert_eq!(EMBER, crate_constants::EMBER_PROGRAM_ID.to_bytes());
        assert_eq!(SPL_TOKEN, crate_constants::SPL_TOKEN_PROGRAM_ID.to_bytes());
        assert_eq!(
            SYSTEM_PROGRAM,
            crate_constants::SYSTEM_PROGRAM_ID.to_bytes()
        );
    }

    #[test]
    fn the_exchange_accounts_are_mainnets() {
        mainnet();
        assert_eq!(
            LOG_AUTHORITY,
            crate_constants::PROD_PHOENIX_LOG_AUTHORITY.to_bytes()
        );
        assert_eq!(
            GLOBAL_CONFIG,
            crate_constants::PROD_PHOENIX_GLOBAL_CONFIGURATION.to_bytes()
        );
        assert_eq!(USDC_MINT, crate_constants::USDC_MINT.to_bytes());
        assert_eq!(
            EMBER_STATE,
            crate_constants::get_ember_state_address()
                .unwrap()
                .to_bytes()
        );
        assert_eq!(
            EMBER_VAULT,
            crate_constants::get_ember_vault_address()
                .unwrap()
                .to_bytes()
        );
        // The crate has no constant for Phoenix's collateral mint; it derives the vault from it.
        assert_eq!(
            GLOBAL_VAULT,
            crate_constants::get_global_vault_address(&PHOENIX_USDC_MINT.into())
                .unwrap()
                .to_bytes()
        );
    }

    /// Some bump makes `seeds` derive `address` under `program`: whether it is the canonical
    /// bump does not matter here, since Phoenix derived the address.
    fn derives<const N: usize>(seeds: &[&[u8]; N], program: &Pubkey, address: &Pubkey) -> bool {
        (0..=u8::MAX).any(|bump| derive_address_const(seeds, Some(bump), program) == *address)
    }

    #[test]
    fn the_program_addresses_derive_from_their_seeds() {
        // Seeds from Eternal's IDL (`log`, `global`) and from the crate's derivations.
        assert!(derives(&[b"log"], &ETERNAL, &LOG_AUTHORITY));
        assert!(derives(&[b"global"], &ETERNAL, &GLOBAL_CONFIG));
        assert!(derives(
            &[b"vault", &PHOENIX_USDC_MINT],
            &ETERNAL,
            &GLOBAL_VAULT
        ));
        assert!(derives(&[&ETERNAL, b"state"], &EMBER, &EMBER_STATE));
        assert!(derives(&[&ETERNAL, b"vault"], &EMBER, &EMBER_VAULT));
        assert!(!derives(&[b"log"], &ETERNAL, &GLOBAL_CONFIG));
    }

    /// The address the research table lists in the row that starts with `label`.
    fn documented(label: &str) -> Pubkey {
        const RESEARCH: &str = include_str!("../../../../../docs/research/phoenix.md");
        let row = format!("| {label} | `");
        let mut rows = RESEARCH.lines().filter(|line| line.starts_with(&row));
        let line = rows.next().unwrap_or_else(|| panic!("no row for {label}"));
        assert!(rows.next().is_none(), "two rows for {label}");
        let address = line[row.len()..].split('`').next().unwrap();
        pinocchio_pubkey::from_str(address)
    }

    #[test]
    fn the_addresses_are_the_researched_ones() {
        let rows = [
            ("Eternal", ETERNAL),
            ("Hawkeye", HAWKEYE),
            ("Ember", EMBER),
            ("GlobalConfig", GLOBAL_CONFIG),
            ("PerpAssetMap", PERP_ASSET_MAP),
            ("GlobalTraderIndex (GTI) header", GLOBAL_TRADER_INDEX),
            ("ActiveTraderBuffer (ATB) header", ACTIVE_TRADER_BUFFER),
            ("WithdrawQueue", WITHDRAW_QUEUE),
            ("Global vault", GLOBAL_VAULT),
            ("Phoenix USDC mint", PHOENIX_USDC_MINT),
            ("Log authority", LOG_AUTHORITY),
        ];
        for (label, address) in rows {
            assert_eq!(documented(label), address, "{label}");
        }
    }

    #[test]
    fn the_trader_account_is_the_one_phoenix_activates() {
        // The onboarding rules of `docs/research/phoenix.md` section 2: PDA index and
        // subaccount 0, 32 to 128 positions.
        assert_eq!((TRADER_PDA_INDEX, TRADER_SUBACCOUNT), (0, 0));
        assert!((32..=128).contains(&MAX_POSITIONS));
        assert!(MAX_POSITIONS >= u64::try_from(super::super::MAX_MARKETS).unwrap());
    }
}
