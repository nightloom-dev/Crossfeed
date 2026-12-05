//! What can go wrong when loading or driving the fork.

use std::path::PathBuf;

use solana_transaction_error::TransactionError;

/// Why the fork could not do what was asked.
#[derive(Debug, thiserror::Error)]
#[non_exhaustive]
pub enum ForkError {
    /// There is no snapshot where one was expected.
    #[error("no mainnet snapshot in {}: run `make fork-snapshot`", dir.display())]
    NoSnapshot {
        /// Where the snapshot was looked for.
        dir: PathBuf,
    },

    /// A snapshot file could not be read.
    #[error("cannot read {}: {source}", path.display())]
    Io {
        /// The file.
        path: PathBuf,
        /// What the operating system said.
        source: std::io::Error,
    },

    /// The manifest is not one `fork/snapshot.py` writes.
    #[error("invalid snapshot manifest: {0}")]
    Manifest(String),

    /// A file differs from what the manifest recorded: the snapshot is incomplete or edited.
    #[error("{} does not match the manifest ({reason}): run `make fork-snapshot`", path.display())]
    Corrupt {
        /// The file.
        path: PathBuf,
        /// How it differs.
        reason: String,
    },

    /// Nothing in the snapshot has this name (`fork/accounts.toml` lists the names).
    #[error("nothing is named {0:?} in the snapshot (names are listed in fork/accounts.toml)")]
    UnknownName(String),

    /// The fork refused a program or an account from the snapshot.
    #[error("cannot load {name} into the fork: {reason}")]
    Load {
        /// What was being loaded.
        name: String,
        /// Why it was refused.
        reason: String,
    },

    /// A transaction could not be signed: the signers given are not the ones it needs.
    #[error("cannot sign the transaction: {0}")]
    Sign(String),

    /// A transaction could not be compiled: more accounts than a message can name, or a
    /// lookup table that does not resolve.
    #[error("cannot compile the transaction: {0}")]
    Compile(String),

    /// A transaction is larger than a packet carries, so no validator would take it.
    #[error("the transaction takes {size} bytes, more than the {limit} a packet carries")]
    TooLarge {
        /// Its size, signed, on the wire.
        size: usize,
        /// The most a transaction may take.
        limit: usize,
    },

    /// A transaction failed; its logs say why.
    #[error("transaction failed: {error}\n{}", logs.join("\n"))]
    Transaction {
        /// The runtime's error.
        error: TransactionError,
        /// The program logs, in order.
        logs: Vec<String>,
    },

    /// A venue account does not have the layout this harness expects: the venue changed.
    #[error("unexpected layout of {account}: {reason}")]
    Layout {
        /// The account, by name or address.
        account: String,
        /// What did not match.
        reason: String,
    },

    /// A price or time change that the venues cannot represent.
    #[error("out of range: {0}")]
    OutOfRange(String),

    /// Something the fork does not do, such as setting a token account of a mint with
    /// extensions.
    #[error("not supported by the fork: {0}")]
    Unsupported(String),

    /// A venue's SDK refused to build an instruction, such as one that moves nothing.
    #[error("the venue's SDK cannot build the instruction: {0}")]
    Sdk(String),

    /// A venue did something this harness does not expect: the venue changed, or the
    /// harness is wrong.
    #[error("unexpected venue behaviour: {0}")]
    Unexpected(String),
}

impl From<phoenix_rise_ix::error::PhoenixIxError> for ForkError {
    fn from(error: phoenix_rise_ix::error::PhoenixIxError) -> Self {
        Self::Sdk(error.to_string())
    }
}
