//! The threat model and the code agree (`docs/security/threat-model.md`, section 1.2).
//!
//! - Every threat a test names in its doc comment (`/// Threat: T-17, T-18.`) is a row of the
//!   model.
//! - Every test or name the model cites after a file's path is in that file: a backticked path
//!   followed by backticked names with only commas, colons, semicolons, parentheses or "and"
//!   between them, as in "`programs/ballast/tests/settings.rs` (`a_test`, `another`)". A name
//!   ending in "…" cites every name it begins.
//! - Every journal row the model cites ("J 2026-12-03 «Row»", or "«Row», «Another»" after it)
//!   is a row of the journal, `ballast-tech.md` section 15, with that date.

#![allow(
    clippy::unwrap_used,
    clippy::panic,
    clippy::indexing_slicing,
    reason = "a test of documents: a file that cannot be read is a failure to report, and the \
              offsets come from searching the same text"
)]

use std::collections::BTreeSet;
use std::fs;
use std::path::{Path, PathBuf};

const MODEL: &str = "docs/security/threat-model.md";
const JOURNAL: &str = "ballast-tech.md";
/// Where Rust code that may name a threat lives, from the repository's root.
const CODE: [&str; 3] = ["programs", "crates", "fork"];

/// The repository's root.
fn root() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../..")
        .canonicalize()
        .unwrap()
}

fn read(path: &str) -> String {
    fs::read_to_string(root().join(path)).unwrap_or_else(|error| panic!("{path}: {error}"))
}

/// The threats the model defines: the first cell of each row that begins with a threat's ID.
fn threats(model: &str) -> BTreeSet<&str> {
    model
        .lines()
        .filter_map(|line| line.strip_prefix("| T-"))
        .filter_map(|rest| rest.split_once(" |"))
        .map(|(number, _)| number)
        .collect()
}

/// Whether `path` names a Rust file.
fn is_rust(path: &str) -> bool {
    Path::new(path)
        .extension()
        .is_some_and(|extension| extension == "rs")
}

/// Rust files under `dir`, recursively, without build output.
fn rust_files(dir: &Path) -> Vec<PathBuf> {
    let mut files = Vec::new();
    let mut dirs = vec![dir.to_path_buf()];
    while let Some(dir) = dirs.pop() {
        for entry in fs::read_dir(&dir).unwrap() {
            let path = entry.unwrap().path();
            let name = path.file_name().unwrap().to_string_lossy();
            if path.is_dir() {
                if name != "target" && name != "node_modules" && !name.starts_with('.') {
                    dirs.push(path);
                }
            } else if is_rust(&name) {
                files.push(path);
            }
        }
    }
    files
}

/// Whether `text`, between two backticked spans, only joins them into one list.
fn joins(text: &str) -> bool {
    text.split([' ', ',', ':', ';', '(', ')'])
        .all(|word| word.is_empty() || word == "and")
}

/// Whether `token` is a path to a file: it has a directory or an extension.
fn is_path(token: &str) -> bool {
    !token.contains(' ')
        && (token.contains('/')
            || token
                .rsplit_once('.')
                .is_some_and(|(_, ext)| ext.len() <= 4))
        && token.chars().any(|c| c.is_ascii_alphabetic())
}

/// Whether `token` is a name in `snake_case` with at least one underscore, possibly ending
/// in "…": a test's name, or a function's or field's.
fn is_cited_name(token: &str) -> bool {
    let name = token.strip_suffix('…').unwrap_or(token);
    name.contains('_')
        && name.starts_with(|c: char| c.is_ascii_lowercase())
        && name
            .chars()
            .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '_')
}

/// Whether `text` holds `name` as a whole word, or, for a name ending in "…", a word that
/// begins with it.
fn holds(text: &str, name: &str) -> bool {
    let (name, prefix) = match name.strip_suffix('…') {
        Some(start) => (start, true),
        None => (name, false),
    };
    let word = |c: char| c.is_ascii_alphanumeric() || c == '_';
    text.match_indices(name).any(|(at, _)| {
        let before = text[..at].chars().next_back();
        let after = text[at..]
            .strip_prefix(name)
            .and_then(|rest| rest.chars().next());
        !before.is_some_and(word) && (prefix || !after.is_some_and(word))
    })
}

#[test]
fn every_threat_a_test_names_is_in_the_model() {
    let model = read(MODEL);
    let known = threats(&model);
    assert!(known.len() > 80, "the model's threats were not found");
    let mut named = 0;
    for dir in CODE {
        for file in rust_files(&root().join(dir)) {
            let text = fs::read_to_string(&file).unwrap();
            for (number, line) in text.lines().enumerate() {
                let Some(ids) = line.trim_start().strip_prefix("/// Threat:") else {
                    continue;
                };
                let ids = ids.trim().strip_suffix('.').unwrap_or(ids);
                for id in ids.split(',').map(str::trim) {
                    let number_part = id.strip_prefix("T-").unwrap_or("");
                    assert!(
                        known.contains(number_part),
                        "{}:{}: {id} is not a threat in {MODEL}",
                        file.strip_prefix(root()).unwrap_or(&file).display(),
                        number + 1
                    );
                    named += 1;
                }
            }
        }
    }
    assert!(named > 0, "no test names a threat");
}

#[test]
fn every_name_the_model_cites_is_in_the_file_it_cites() {
    let model = read(MODEL);
    let mut checked = 0;
    for line in model.lines() {
        // Text and backticked spans alternate: text, span, text, span, ...
        let parts: Vec<&str> = line.split('`').collect();
        let mut file: Option<(&str, String)> = None;
        for (index, token) in parts.iter().enumerate().skip(1).step_by(2) {
            if is_path(token) {
                file = if is_rust(token) {
                    Some((token, read(token)))
                } else {
                    fs::read_to_string(root().join(token))
                        .ok()
                        .map(|text| (*token, text))
                };
            } else if let Some((path, text)) = &file
                && is_cited_name(token)
            {
                assert!(holds(text, token), "{MODEL} cites `{token}` in {path}");
                checked += 1;
            }
            if !parts.get(index + 1).is_some_and(|text| joins(text)) {
                file = None;
            }
        }
    }
    assert!(checked > 50, "only {checked} citations found");
}

#[test]
fn every_journal_row_the_model_cites_is_in_the_journal() {
    let model = read(MODEL);
    let journal = read(JOURNAL);
    let mut checked = 0;
    for (at, _) in model.match_indices("J 20") {
        let citation = &model[at + 2..];
        let Some((date, rest)) = citation.split_once(' ') else {
            continue;
        };
        let mut rest = rest;
        while let Some(quoted) = rest.strip_prefix('«') {
            let (title, after) = quoted.split_once('»').unwrap();
            assert!(
                journal.contains(&format!("| {date} | {title} |")),
                "{MODEL} cites the journal row {date} «{title}»"
            );
            checked += 1;
            rest = after.strip_prefix(", ").unwrap_or("");
        }
    }
    assert!(checked > 20, "only {checked} journal citations found");
}
