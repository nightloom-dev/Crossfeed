//! Errors: `vectors/errors.json`, for the SDK, and `docs/reference/errors.md`.
//!
//! The program has one error type for its core, [`BallastError`], and one for each venue
//! adapter, each in its own areas of the codes (ADR 0006). Every enumeration of the source
//! whose values carry [`CODE_BASE`] is one of them, and each is checked against its own list,
//! its `ALL`, so the files hold every code the program returns. The descriptions are the doc
//! comments of the variants.

use std::fmt::Write;

use ballast_program::error::{AREAS, Area, BallastError, CODE_BASE, area};
use ballast_program::venues::kamino::KaminoError;
use ballast_program::venues::phoenix::PhoenixError;
use serde_json::{Value, json};

use crate::json;
use crate::markdown;
use crate::source::SOURCE;

/// An error of the program, as the files show it.
struct Error {
    code: u32,
    name: String,
    /// The enumeration it is a variant of.
    owner: &'static str,
    area: &'static Area,
    doc: &'static str,
}

/// The error types of the program as they compiled: each one's name and its errors' names and
/// codes, in the order of its `ALL`.
fn compiled() -> [(&'static str, Vec<(String, u32)>); 3] {
    fn listed<E: core::fmt::Debug + Copy>(all: &[E], code: fn(E) -> u32) -> Vec<(String, u32)> {
        all.iter()
            .map(|&error| (format!("{error:?}"), code(error)))
            .collect()
    }
    [
        (
            "BallastError",
            listed(BallastError::ALL, BallastError::code),
        ),
        ("KaminoError", listed(KaminoError::ALL, KaminoError::code)),
        (
            "PhoenixError",
            listed(PhoenixError::ALL, PhoenixError::code),
        ),
    ]
}

/// The name of the program's error `code`, as the vectors give an error: one name for one code
/// across the program's error types.
///
/// # Panics
/// If `code` is none of the program's, or its name is another error's too.
pub(crate) fn name(code: u32) -> String {
    let errors: Vec<(String, u32)> = compiled()
        .into_iter()
        .flat_map(|(_, errors)| errors)
        .collect();
    let (name, _) = errors
        .iter()
        .find(|(_, at)| *at == code)
        .unwrap_or_else(|| panic!("{code:#x} is not one of the program's errors"));
    assert_eq!(
        errors.iter().filter(|(other, _)| other == name).count(),
        1,
        "{name} names more than one of the program's errors"
    );
    name.clone()
}

/// The enumerations of the source whose values are the program's codes, by name, with the
/// file that declares each.
fn declared() -> Vec<(&'static str, &'static str)> {
    let base = u64::from(CODE_BASE >> 16);
    SOURCE
        .enumerations()
        .filter(|(_, _, variants)| variants.iter().any(|variant| variant.value >> 16 == base))
        .map(|(name, file, _)| (name, file))
        .collect()
}

/// Every error of the program with its doc, in code order.
fn errors() -> Vec<Error> {
    let compiled = compiled();
    let mut names: Vec<&str> = compiled.iter().map(|(name, _)| *name).collect();
    names.sort_unstable();
    let declared: Vec<&str> = declared().into_iter().map(|(name, _)| name).collect();
    assert_eq!(
        declared, names,
        "every error type the source declares is listed in compiled(), and no other"
    );
    let mut errors = Vec::new();
    for (owner, listed) in compiled {
        let variants = SOURCE.variants(owner);
        let source: Vec<(&str, u64)> = variants
            .iter()
            .map(|variant| (variant.name.as_str(), variant.value))
            .collect();
        let built: Vec<(&str, u64)> = listed
            .iter()
            .map(|(name, code)| (name.as_str(), u64::from(*code)))
            .collect();
        assert_eq!(
            source, built,
            "the variants of {owner} are the errors of {owner}::ALL, in its order"
        );
        for (variant, (name, code)) in variants.iter().zip(listed) {
            let area =
                area(code).unwrap_or_else(|| panic!("{owner}::{name}, 0x{code:08x}: no area"));
            errors.push(Error {
                code,
                name,
                owner,
                area,
                doc: &variant.doc,
            });
        }
    }
    errors.sort_by_key(|error| error.code);
    assert!(
        errors.windows(2).all(|pair| pair[0].code < pair[1].code),
        "no code repeats across the error types"
    );
    for listed in AREAS {
        let mut owners: Vec<&str> = errors
            .iter()
            .filter(|error| error.area == listed)
            .map(|error| error.owner)
            .collect();
        owners.dedup();
        assert_eq!(owners.len(), 1, "{listed:?} holds the codes of {owners:?}");
    }
    errors
}

/// The error type whose codes are in `area`: its name and the file that declares it.
fn owner(area: &Area) -> (&'static str, &'static str) {
    let errors = errors();
    let owner = errors
        .iter()
        .find(|error| error.area == area)
        .map_or_else(|| panic!("{area:?} has no codes"), |error| error.owner);
    declared()
        .into_iter()
        .find(|&(name, _)| name == owner)
        .unwrap_or_else(|| panic!("{owner} is not declared"))
}

/// The anchor of the section of `area` in the reference: the heading's text as a link
/// target, `kamino-0xba1104xx`.
fn anchor(area: &Area) -> String {
    format!("{}-0x{:06x}xx", area.name.replace(' ', "-"), prefix(area))
}

/// The anchor in the reference of the section that lists the error type `owner`: none for
/// the core's, which the reference opens with.
pub(crate) fn section(owner: &str) -> Option<String> {
    let errors = errors();
    let error = errors.iter().find(|error| error.owner == owner)?;
    (owner != "BallastError").then(|| anchor(error.area))
}

/// The first three bytes of the codes of `area`: `0xba1101` for the accounts.
fn prefix(area: &Area) -> u32 {
    (CODE_BASE >> 8) | u32::from(area.block)
}

/// `vectors/errors.json`.
pub(crate) fn vectors() -> String {
    let areas = AREAS
        .iter()
        .map(|area| json!({ "block": area.block, "name": area.name }))
        .collect();
    let errors = errors()
        .iter()
        .map(|error| {
            json!({
                "code": error.code,
                "hex": format!("0x{:08x}", error.code),
                "name": error.name,
                "area": error.area.name,
                "description": markdown::cell(error.doc, &markdown::nowhere),
            })
        })
        .collect::<Vec<Value>>();
    json::file(
        &json::about("The error codes of the Ballast program (ADR 0004, ADR 0006)"),
        &[("base", json!(CODE_BASE))],
        &[("areas", areas), ("errors", errors)],
    )
}

/// `docs/reference/errors.md`.
pub(crate) fn reference() -> String {
    let places = |name: &str| crate::place(name, "errors.md");
    let mut text = markdown::title("Errors");
    writeln!(
        text,
        "\n{}",
        markdown::block(SOURCE.module("error.rs"), &places)
    )
    .unwrap();
    let errors = errors();
    for area in AREAS {
        writeln!(
            text,
            "\n## {} (`0x{:06x}xx`)\n",
            markdown::capitalized(area.name),
            prefix(area)
        )
        .unwrap();
        // A venue adapter's area opens with what its module says of its errors.
        let (owner, file) = owner(area);
        if owner != "BallastError" {
            writeln!(
                text,
                "{}\n\nVariants of `{owner}`.\n",
                markdown::block(SOURCE.module(file), &places)
            )
            .unwrap();
        }
        text.push_str(&markdown::table(
            ["Code", "Decimal", "Name", "What failed"],
            errors
                .iter()
                .filter(|error| error.area == area)
                .map(|error| {
                    [
                        format!("`0x{:08x}`", error.code),
                        error.code.to_string(),
                        format!("`{}`", error.name),
                        markdown::cell(error.doc, &places),
                    ]
                }),
        ));
    }
    text
}

#[test]
fn every_area_has_an_anchor_its_heading_makes() {
    // GitHub's anchors: lower case, spaces to hyphens, punctuation other than hyphens dropped.
    let accounts = AREAS.iter().find(|area| area.name == "accounts").unwrap();
    assert_eq!(anchor(accounts), "accounts-0xba1101xx");
    let data = AREAS.iter().find(|area| area.block == 0).unwrap();
    assert_eq!(anchor(data), "instruction-data-0xba1100xx");
    assert_eq!(section("BallastError"), None);
    assert_eq!(section("KaminoError").as_deref(), Some("kamino-0xba1104xx"));
    assert_eq!(section("NoSuchError"), None);
}
