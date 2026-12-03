//! The mainnet snapshot a fork starts from, as `fork/snapshot.py` writes it.
//!
//! A snapshot is a directory: `programs/<name>.so`, `accounts/<group>.<name>.bin`,
//! `sysvars/<name>.bin` and `manifest.json`, which records where and when each was
//! fetched and its SHA-256. Every file is checked against the manifest when read, so
//! a partial or edited snapshot fails loudly instead of producing odd test results.

use std::{
    collections::BTreeMap,
    fs,
    path::{Path, PathBuf},
    str::FromStr,
};

use serde::Deserialize;
use sha2::{Digest, Sha256};
use solana_account::Account;
use solana_address::Address;

use crate::ForkError;

/// The environment variable that points the harness at another snapshot directory.
pub const SNAPSHOT_DIR_VAR: &str = "BALLAST_FORK_SNAPSHOT";

/// The manifest format this crate reads; `fork/snapshot.py` writes the same number.
/// Format 2 added the last restart slot.
const FORMAT: u32 = 2;

/// The sysvars a snapshot carries, in the order they are loaded: the clock last, once
/// the epoch schedule it is read against is in place.
///
/// Phoenix checks the cluster's last restart slot against the one its exchange
/// acknowledged and refuses every trade on a mismatch, so a fork must carry mainnet's.
const SYSVARS: [&str; 4] = ["epoch_schedule", "rent", "last_restart_slot", "clock"];

/// Where and when a snapshot was taken.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Provenance {
    /// The RPC it was fetched from: scheme and host only, as keys live in paths.
    pub rpc: String,
    /// The node software that RPC ran.
    pub node_version: Option<String>,
    /// When the fetch finished, ISO 8601 in UTC.
    pub fetched_at: String,
    /// The mainnet slot the accounts describe.
    pub slot: u64,
    /// The mainnet clock at that slot, in unix seconds.
    pub unix_timestamp: i64,
}

/// A program in the snapshot.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct Program {
    pub(crate) id: Address,
    pub(crate) loader: Address,
    size: u64,
    sha256: String,
}

/// An account in the snapshot: everything but its data, which stays on disk until read.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct Stored {
    pub(crate) address: Address,
    owner: Address,
    lamports: u64,
    executable: bool,
    rent_epoch: u64,
    size: u64,
    sha256: String,
}

/// A mainnet snapshot on disk, its manifest read and checked.
#[derive(Clone, Debug)]
pub struct Snapshot {
    dir: PathBuf,
    provenance: Provenance,
    programs: BTreeMap<String, Program>,
    accounts: BTreeMap<String, Stored>,
    sysvars: BTreeMap<String, Stored>,
    features: Vec<(Address, u64)>,
}

impl Snapshot {
    /// The snapshot in `$BALLAST_FORK_SNAPSHOT`, or else the one `make fork-snapshot`
    /// writes to `fork/snapshot/`.
    ///
    /// # Errors
    ///
    /// [`ForkError::NoSnapshot`] if there is none, and what [`Snapshot::open`] returns.
    pub fn locate() -> Result<Self, ForkError> {
        let dir = std::env::var_os(SNAPSHOT_DIR_VAR).map_or_else(
            || Path::new(env!("CARGO_MANIFEST_DIR")).join("snapshot"),
            PathBuf::from,
        );
        Self::open(dir)
    }

    /// The snapshot in `dir`.
    ///
    /// Reads and checks the manifest only; files are read, and checked against it, when
    /// a fork loads them.
    ///
    /// # Errors
    ///
    /// [`ForkError::NoSnapshot`] if `dir` has no manifest, [`ForkError::Io`] if it cannot
    /// be read, and [`ForkError::Manifest`] if it is not one `fork/snapshot.py` writes.
    pub fn open(dir: impl Into<PathBuf>) -> Result<Self, ForkError> {
        let dir = dir.into();
        let path = dir.join("manifest.json");
        if !path.is_file() {
            return Err(ForkError::NoSnapshot { dir });
        }
        let text = fs::read(&path).map_err(|source| ForkError::Io { path, source })?;
        let manifest: Manifest = serde_json::from_slice(&text)
            .map_err(|error| ForkError::Manifest(error.to_string()))?;
        Self::from_manifest(dir, manifest)
    }

    fn from_manifest(dir: PathBuf, manifest: Manifest) -> Result<Self, ForkError> {
        if manifest.format != FORMAT {
            return Err(ForkError::Manifest(format!(
                "format {} where {FORMAT} is expected: run `make fork-snapshot`",
                manifest.format
            )));
        }
        let programs = manifest
            .programs
            .into_iter()
            .map(|(name, record)| {
                check_name(&name)?;
                let program = Program {
                    id: parse_address(&name, &record.id)?,
                    loader: parse_address(&name, &record.loader)?,
                    size: record.size,
                    sha256: record.sha256,
                };
                Ok((name, program))
            })
            .collect::<Result<BTreeMap<_, _>, ForkError>>()?;
        let accounts = stored(manifest.accounts)?;
        let sysvars = stored(manifest.sysvars)?;
        if let Some(missing) = SYSVARS.iter().find(|name| !sysvars.contains_key(**name)) {
            return Err(ForkError::Manifest(format!("no {missing} sysvar")));
        }
        if let Some(name) = accounts.keys().find(|name| programs.contains_key(*name)) {
            return Err(ForkError::Manifest(format!(
                "{name} is both a program and an account"
            )));
        }
        let features = manifest
            .features
            .iter()
            .map(|(id, slot)| Ok((parse_address("features", id)?, *slot)))
            .collect::<Result<Vec<_>, ForkError>>()?;
        Ok(Self {
            dir,
            provenance: Provenance {
                rpc: manifest.rpc,
                node_version: manifest.node_version,
                fetched_at: manifest.fetched_at,
                slot: manifest.clock.slot,
                unix_timestamp: manifest.clock.unix_timestamp,
            },
            programs,
            accounts,
            sysvars,
            features,
        })
    }

    /// The directory the snapshot is in.
    #[must_use]
    pub fn dir(&self) -> &Path {
        &self.dir
    }

    /// Where and when the snapshot was taken.
    #[must_use]
    pub fn provenance(&self) -> &Provenance {
        &self.provenance
    }

    /// The address of a program (`klend`) or an account (`kamino.jlp_reserve`), by the
    /// name `fork/accounts.toml` gives it.
    ///
    /// # Errors
    ///
    /// [`ForkError::UnknownName`] if nothing has this name.
    pub fn address(&self, name: &str) -> Result<Address, ForkError> {
        self.programs
            .get(name)
            .map(|program| program.id)
            .or_else(|| self.accounts.get(name).map(|account| account.address))
            .ok_or_else(|| ForkError::UnknownName(name.to_owned()))
    }

    /// Every name in the snapshot with its address: programs, then accounts.
    pub fn names(&self) -> impl Iterator<Item = (&str, Address)> {
        let programs = self.programs.iter().map(|(name, p)| (name.as_str(), p.id));
        let accounts = self
            .accounts
            .iter()
            .map(|(name, a)| (name.as_str(), a.address));
        programs.chain(accounts)
    }

    /// The runtime features active on mainnet, with the slot each was activated at.
    pub(crate) fn features(&self) -> &[(Address, u64)] {
        &self.features
    }

    /// The programs, by name.
    pub(crate) fn programs(&self) -> impl Iterator<Item = (&str, &Program)> {
        self.programs.iter().map(|(name, p)| (name.as_str(), p))
    }

    /// The accounts, by name.
    pub(crate) fn accounts(&self) -> impl Iterator<Item = (&str, &Stored)> {
        self.accounts.iter().map(|(name, a)| (name.as_str(), a))
    }

    /// The sysvars, in the order they must be loaded.
    pub(crate) fn sysvars(&self) -> impl Iterator<Item = (&str, &Stored)> {
        SYSVARS
            .iter()
            .filter_map(|name| self.sysvars.get(*name).map(|sysvar| (*name, sysvar)))
    }

    /// The ELF of a program, checked against the manifest.
    pub(crate) fn read_program(&self, name: &str, program: &Program) -> Result<Vec<u8>, ForkError> {
        self.read_checked(
            &format!("programs/{name}.so"),
            program.size,
            &program.sha256,
        )
    }

    /// An account, its data checked against the manifest.
    pub(crate) fn read_account(&self, name: &str, stored: &Stored) -> Result<Account, ForkError> {
        self.read_stored(&format!("accounts/{name}.bin"), stored)
    }

    /// A sysvar account, its data checked against the manifest.
    pub(crate) fn read_sysvar(&self, name: &str, stored: &Stored) -> Result<Account, ForkError> {
        self.read_stored(&format!("sysvars/{name}.bin"), stored)
    }

    fn read_stored(&self, file: &str, stored: &Stored) -> Result<Account, ForkError> {
        Ok(Account {
            lamports: stored.lamports,
            data: self.read_checked(file, stored.size, &stored.sha256)?,
            owner: stored.owner,
            executable: stored.executable,
            rent_epoch: stored.rent_epoch,
        })
    }

    fn read_checked(&self, file: &str, size: u64, sha256: &str) -> Result<Vec<u8>, ForkError> {
        let path = self.dir.join(file);
        let data = fs::read(&path).map_err(|source| match source.kind() {
            std::io::ErrorKind::NotFound => ForkError::Corrupt {
                path: path.clone(),
                reason: "missing".to_owned(),
            },
            _ => ForkError::Io {
                path: path.clone(),
                source,
            },
        })?;
        if u64::try_from(data.len()).ok() != Some(size) {
            return Err(ForkError::Corrupt {
                path,
                reason: format!("{} bytes where the manifest says {size}", data.len()),
            });
        }
        let actual = hex(&Sha256::digest(&data));
        if actual != sha256 {
            return Err(ForkError::Corrupt {
                path,
                reason: format!("SHA-256 {actual} where the manifest says {sha256}"),
            });
        }
        Ok(data)
    }
}

/// The manifest as `fork/snapshot.py` writes it. Fields this crate does not use (the
/// deploy slot of each program, its upgrade authority) are there for people.
#[derive(Deserialize)]
struct Manifest {
    format: u32,
    rpc: String,
    node_version: Option<String>,
    fetched_at: String,
    clock: ClockRecord,
    programs: BTreeMap<String, ProgramRecord>,
    accounts: BTreeMap<String, AccountRecord>,
    sysvars: BTreeMap<String, AccountRecord>,
    features: BTreeMap<String, u64>,
}

#[derive(Deserialize)]
struct ClockRecord {
    slot: u64,
    unix_timestamp: i64,
}

#[derive(Deserialize)]
struct ProgramRecord {
    id: String,
    loader: String,
    size: u64,
    sha256: String,
}

#[derive(Deserialize)]
struct AccountRecord {
    address: String,
    owner: String,
    lamports: u64,
    executable: bool,
    rent_epoch: u64,
    size: u64,
    sha256: String,
}

fn stored(records: BTreeMap<String, AccountRecord>) -> Result<BTreeMap<String, Stored>, ForkError> {
    records
        .into_iter()
        .map(|(name, record)| {
            check_name(&name)?;
            let stored = Stored {
                address: parse_address(&name, &record.address)?,
                owner: parse_address(&name, &record.owner)?,
                lamports: record.lamports,
                executable: record.executable,
                rent_epoch: record.rent_epoch,
                size: record.size,
                sha256: record.sha256,
            };
            Ok((name, stored))
        })
        .collect()
}

/// Names become file names: lowercase letters, digits, `_` and `.` only.
fn check_name(name: &str) -> Result<(), ForkError> {
    let allowed = |c: char| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '_' || c == '.';
    if name.is_empty() || name.starts_with('.') || !name.chars().all(allowed) {
        return Err(ForkError::Manifest(format!("{name:?} is not a valid name")));
    }
    Ok(())
}

fn parse_address(name: &str, text: &str) -> Result<Address, ForkError> {
    Address::from_str(text)
        .map_err(|_| ForkError::Manifest(format!("{name}: {text:?} is not an address")))
}

fn hex(bytes: &[u8]) -> String {
    use std::fmt::Write as _;
    bytes.iter().fold(String::new(), |mut out, byte| {
        let _ = write!(out, "{byte:02x}");
        out
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn names_are_safe_file_names() {
        for name in ["klend", "kamino.jlp_reserve", "spl_token_2022"] {
            assert!(check_name(name).is_ok(), "{name}");
        }
        for name in ["", ".hidden", "../escape", "a/b", "Upper", "with space"] {
            assert!(check_name(name).is_err(), "{name}");
        }
    }

    #[test]
    fn hashes_print_as_lowercase_hex() {
        assert_eq!(
            hex(&Sha256::digest(b"abc")),
            "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
        );
    }

    #[test]
    fn a_missing_snapshot_says_how_to_fetch_one() {
        let error = Snapshot::open("/nonexistent/snapshot").unwrap_err();
        assert!(matches!(error, ForkError::NoSnapshot { .. }));
        assert!(error.to_string().contains("make fork-snapshot"));
    }

    /// A snapshot directory with one account, `test.data`, that removes itself.
    struct Scratch(PathBuf);

    impl Scratch {
        const ADDRESS: &str = "11111111111111111111111111111111";

        fn new(test: &str, format: u32, data: &[u8]) -> Self {
            let dir =
                std::env::temp_dir().join(format!("ballast-fork-{test}-{}", std::process::id()));
            fs::create_dir_all(dir.join("accounts")).unwrap();
            fs::write(dir.join("accounts/test.data.bin"), data).unwrap();
            let account = serde_json::json!({
                "address": Self::ADDRESS, "owner": Self::ADDRESS, "lamports": 1,
                "executable": false, "rent_epoch": 0, "size": data.len(),
                "sha256": hex(&Sha256::digest(data)),
            });
            let manifest = serde_json::json!({
                "format": format, "rpc": "https://rpc.example", "node_version": "4.4.2",
                "fetched_at": "2026-12-03T21:11:00+00:00",
                "clock": { "slot": 7, "unix_timestamp": 1_796_332_298 },
                "programs": {}, "accounts": { "test.data": account },
                "sysvars": {
                    "clock": account, "rent": account, "epoch_schedule": account,
                    "last_restart_slot": account,
                },
                "features": {},
            });
            fs::write(dir.join("manifest.json"), manifest.to_string()).unwrap();
            Self(dir)
        }

        fn read(&self) -> Result<Account, ForkError> {
            let snapshot = Snapshot::open(&self.0)?;
            let (name, stored) = snapshot.accounts().next().unwrap();
            snapshot.read_account(name, stored)
        }

        fn overwrite(&self, data: &[u8]) {
            fs::write(self.0.join("accounts/test.data.bin"), data).unwrap();
        }
    }

    impl Drop for Scratch {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn files_are_read_only_as_the_manifest_recorded_them() {
        let scratch = Scratch::new("checked", FORMAT, b"abc");
        assert_eq!(scratch.read().unwrap().data, b"abc");

        scratch.overwrite(b"abd");
        let error = scratch.read().unwrap_err();
        assert!(error.to_string().contains("SHA-256"), "{error}");

        scratch.overwrite(b"abcd");
        let error = scratch.read().unwrap_err();
        assert!(error.to_string().contains("4 bytes"), "{error}");

        fs::remove_file(scratch.0.join("accounts/test.data.bin")).unwrap();
        let error = scratch.read().unwrap_err();
        assert!(matches!(error, ForkError::Corrupt { ref reason, .. } if reason == "missing"));
    }

    #[test]
    fn a_manifest_of_another_format_is_refused() {
        let scratch = Scratch::new("format", FORMAT + 1, b"abc");
        let error = Snapshot::open(&scratch.0).unwrap_err();
        assert!(matches!(error, ForkError::Manifest(_)));
        assert!(error.to_string().contains("make fork-snapshot"), "{error}");
    }

    #[test]
    fn provenance_comes_from_the_manifest() {
        let scratch = Scratch::new("provenance", FORMAT, b"abc");
        let snapshot = Snapshot::open(&scratch.0).unwrap();
        assert_eq!(
            snapshot.provenance(),
            &Provenance {
                rpc: "https://rpc.example".to_owned(),
                node_version: Some("4.4.2".to_owned()),
                fetched_at: "2026-12-03T21:11:00+00:00".to_owned(),
                slot: 7,
                unix_timestamp: 1_796_332_298,
            }
        );
        assert_eq!(
            snapshot.address("test.data").unwrap().to_string(),
            Scratch::ADDRESS
        );
        assert!(matches!(
            snapshot.address("nope"),
            Err(ForkError::UnknownName(_))
        ));
    }
}
