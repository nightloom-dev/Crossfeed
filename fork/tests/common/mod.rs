//! What the fork tests share.

use std::sync::OnceLock;

use ballast_fork::{Fork, Snapshot};

/// A fresh fork. The first call in a test binary loads the snapshot (about a second);
/// later calls clone it.
pub(crate) fn fork() -> Fork {
    static BASE: OnceLock<Fork> = OnceLock::new();
    BASE.get_or_init(|| {
        let snapshot = Snapshot::locate().expect("a snapshot");
        Fork::new(&snapshot).expect("the snapshot loads")
    })
    .clone()
}
