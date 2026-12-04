//! Golden files written from the program crate.
//!
//! - `programs/ballast/vectors/*.json`, for the SDK and the indexer: each instruction, account,
//!   event and error in bytes, and what it decodes to; and the autopilot's decision on the
//!   venues' data. Their encoders, decoders and readers must match every vector exactly (ADR
//!   0004, ADR 0005, ADR 0009).
//! - `docs/reference/*.md`, for people: the instructions, accounts, events and errors, and the
//!   venues' data the program reads in place, made of the program's own doc comments and
//!   layouts ([`source`]).
//!
//! Each file has a test that fails while the committed file is stale. After an intended
//! change, `make vectors` rewrites every file, and the diff is reviewed like code.
//!
//! In the vectors, 64-bit integers are decimal strings (JSON numbers lose precision above
//! 2^53), keys are base58 and bytes hex, and names are those of the TypeScript API: the
//! program's names in `camelCase`. An enumeration value a reader does not know stays a number.

#![allow(
    clippy::unwrap_used,
    clippy::panic,
    clippy::indexing_slicing,
    clippy::arithmetic_side_effects,
    reason = "a generator of files: a source it cannot read or a stale file is a failure to \
              report, and every offset comes from the layout it writes"
)]

#[path = "../common/mod.rs"]
mod common;

mod accounts;
mod decisions;
mod errors;
mod events;
mod instructions;
mod json;
mod markdown;
mod source;
mod venues;

use std::collections::{BTreeMap, BTreeSet};
use std::fs;
use std::path::Path;

use ballast_program::instruction::Tag;

/// Checks that the file at `path`, from the repository's root, holds `text`. With
/// `BALLAST_UPDATE_VECTORS` set, writes `text` there instead.
fn golden(path: &str, text: &str) {
    let file = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../..")
        .join(path);
    if std::env::var_os("BALLAST_UPDATE_VECTORS").is_some() {
        fs::create_dir_all(file.parent().unwrap()).unwrap();
        fs::write(&file, text).unwrap();
        return;
    }
    let committed = fs::read_to_string(&file)
        .unwrap_or_default()
        .replace("\r\n", "\n");
    if committed != text {
        let line = committed
            .lines()
            .zip(text.lines())
            .position(|(old, new)| old != new)
            .unwrap_or_else(|| committed.lines().count().min(text.lines().count()));
        panic!(
            "{path} is stale from line {}: run `make vectors` and review the diff",
            line + 1
        );
    }
}

/// Where the references describe `name`, as a link from the reference `here`: the
/// instructions, the events and their enumeration, the account and its venues, the errors,
/// the views of Phoenix's margin, the arithmetic of Kamino's health for a decision, and the
/// constants the docs name.
fn place(name: &str, here: &str) -> Option<String> {
    let head = name.split("::").next().unwrap_or(name);
    let (file, anchor) = if Tag::ALL.iter().any(|tag| tag.name() == name) {
        ("instructions.md", name.to_owned())
    } else {
        match head {
            "SettingsChanged" | "SettingsChange" | "VenueOpened" | "FundsMoved"
            | "FundsOperation" | "HealthKind" | "OrderSent" | "OrderAction" | "OrderSide"
            | "Protected" | "WithdrawalFinished" | "WithdrawalUnpaid" => {
                ("events.md", head.to_lowercase())
            }
            "TAG" | "AUTHORITY" | "AUTHORITY_SEED" | "AUTHORITY_BUMP" => {
                ("events.md", "constants".to_owned())
            }
            "BallastAccount" | "VenueKind" | "KaminoConfig" | "PhoenixConfig" => {
                ("accounts.md", head.to_lowercase())
            }
            "PhoenixMarket" => ("accounts.md", "phoenixconfig".to_owned()),
            "Margin" => ("venues.md", "viewmargin".to_owned()),
            "AssetMargin" => ("venues.md", "viewmarginforasset".to_owned()),
            "Prices" => ("venues.md", "viewbbo".to_owned()),
            "INDEX_PRICE_MAX_AGE_SLOTS" => ("venues.md", "constants-1".to_owned()),
            "decision_health" | "no_position" | "borrow_factor_sf" | "Weight" | "in_units"
            | "with_room" | "ReserveRoom" | "WithdrawalCap" | "OriginationFee" | "PriceChecks" => {
                ("venues.md", head.to_lowercase())
            }
            "SEED" | "DISCRIMINATOR" | "VERSION" => ("accounts.md", "constants".to_owned()),
            "BallastError" => ("errors.md", String::new()),
            "KaminoError" | "PhoenixError" => ("errors.md", errors::section(head)?),
            "SETTINGS_DELAY_SECONDS" | "PAYOUT_WINDOW_SLOTS" => {
                ("instructions.md", "constants".to_owned())
            }
            _ => return None,
        }
    };
    match (file == here, anchor.is_empty()) {
        (true, true) => None,
        (true, false) => Some(format!("#{anchor}")),
        (false, true) => Some(file.to_owned()),
        (false, false) => Some(format!("{file}#{anchor}")),
    }
}

#[test]
fn instruction_vectors_are_current() {
    golden(
        "programs/ballast/vectors/instructions.json",
        &instructions::vectors(),
    );
}

#[test]
fn account_vectors_are_current() {
    golden(
        "programs/ballast/vectors/accounts.json",
        &accounts::vectors(),
    );
}

#[test]
fn event_vectors_are_current() {
    golden("programs/ballast/vectors/events.json", &events::vectors());
}

#[test]
fn decision_vectors_are_current() {
    golden(
        "programs/ballast/vectors/decisions.json",
        &decisions::vectors(),
    );
}

#[test]
fn error_vectors_are_current() {
    golden("programs/ballast/vectors/errors.json", &errors::vectors());
}

#[test]
fn instruction_reference_is_current() {
    golden("docs/reference/instructions.md", &instructions::reference());
}

#[test]
fn account_reference_is_current() {
    golden("docs/reference/accounts.md", &accounts::reference());
}

#[test]
fn event_reference_is_current() {
    golden("docs/reference/events.md", &events::reference());
}

#[test]
fn error_reference_is_current() {
    golden("docs/reference/errors.md", &errors::reference());
}

#[test]
fn venue_reference_is_current() {
    golden("docs/reference/venues.md", &venues::reference());
}

/// Every link from a reference to a reference names a page the generator writes, and a heading
/// of it if it names one: a link a doc's intra-doc link became, or one the generator wrote.
#[test]
fn links_between_references_resolve() {
    let pages = [
        ("instructions.md", instructions::reference()),
        ("accounts.md", accounts::reference()),
        ("events.md", events::reference()),
        ("errors.md", errors::reference()),
        ("venues.md", venues::reference()),
    ];
    let anchors: BTreeMap<&str, BTreeSet<String>> = pages
        .iter()
        .map(|(page, text)| (*page, anchors(text)))
        .collect();
    for (page, text) in &pages {
        let targets = text
            .match_indices("](")
            .filter_map(|(at, _)| text[at + 2..].split_once(')'))
            .map(|(target, _)| target)
            .filter(|target| !target.contains("://"));
        for target in targets {
            let (file, anchor) = target.split_once('#').unwrap_or((target, ""));
            let file = if file.is_empty() { page } else { file };
            let headings = anchors
                .get(file)
                .unwrap_or_else(|| panic!("{page} links to {target}: no such reference"));
            assert!(
                anchor.is_empty() || headings.contains(anchor),
                "{page} links to {target}: no such heading"
            );
        }
    }
}

/// The anchors GitHub gives the headings of `text`: each heading in lower case, without
/// punctuation other than hyphens and underscores, its spaces made hyphens; a repeated one
/// with `-1`, `-2` after it.
fn anchors(text: &str) -> BTreeSet<String> {
    let mut seen: BTreeMap<String, usize> = BTreeMap::new();
    let mut fenced = false;
    let mut anchors = BTreeSet::new();
    for line in text.lines() {
        if line.starts_with("```") {
            fenced = !fenced;
        }
        let heading = line.trim_start_matches('#');
        if fenced || heading.len() == line.len() || !heading.starts_with(' ') {
            continue;
        }
        let slug: String = heading
            .trim()
            .to_lowercase()
            .chars()
            .filter(|c| c.is_alphanumeric() || matches!(c, ' ' | '-' | '_'))
            .map(|c| if c == ' ' { '-' } else { c })
            .collect();
        let count = seen.entry(slug.clone()).or_default();
        anchors.insert(if *count == 0 {
            slug
        } else {
            format!("{slug}-{count}")
        });
        *count += 1;
    }
    anchors
}
