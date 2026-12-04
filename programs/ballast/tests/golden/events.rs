//! Events (ADR 0005): `vectors/events.json`, for the SDK's decoder, and
//! `docs/reference/events.md`.
//!
//! The vectors hold the instruction data of the events this program emits and what each
//! decodes to; data that decodes to a newer version or to an unknown event; and data that is
//! not an event. Cases for the reader's walk over a transaction's inner instructions come
//! with the SDK (`ballast-plan.md`, 4.1).

use std::fmt::Write;

use ballast_program::clock::Now;
use ballast_program::events::{self, Event, SettingsChange, SettingsChanged};
use ballast_program::state::SettingsData;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};

use crate::json::{self, backtested, hex, key};
use crate::markdown::{self, Places};
use crate::source::{Field, FieldType, SOURCE};

/// A time in the fixtures: 2025-12-06.
const NOW: i64 = 1_765_000_000;
/// The slot in the fixtures.
const SLOT: u64 = 385_000_000;
/// The account the fixture events are about.
const ACCOUNT: [u8; 32] = [7; 32];

/// `vectors/events.json`.
pub(crate) fn vectors() -> String {
    json::file(
        &json::about("Golden vectors for readers of Ballast events (ADR 0005)"),
        &[],
        &[
            ("events", known()),
            ("newer", newer()),
            ("unknown", unknown()),
            ("rejected", rejected()),
        ],
    )
}

fn at(unix_timestamp: i64) -> Now {
    Now {
        slot: SLOT,
        unix_timestamp,
    }
}

/// Every event type and version, with every value of its enumerations and extreme values.
fn known() -> Vec<Value> {
    let riskier = SettingsData {
        mode: 0,
        ..backtested()
    };
    let delay = 3_600;
    let mut unknown_change = SettingsChanged::new(
        &ACCOUNT,
        5,
        at(NOW),
        SettingsChange::Applied,
        NOW,
        backtested(),
    );
    unknown_change.change = 250;
    let cases = [
        (
            "the account is created",
            SettingsChanged::new(
                &ACCOUNT,
                1,
                at(NOW),
                SettingsChange::Created,
                NOW,
                backtested(),
            ),
        ),
        (
            "safer settings apply at once",
            SettingsChanged::new(
                &ACCOUNT,
                2,
                at(NOW + 60),
                SettingsChange::Applied,
                NOW + 60,
                SettingsData {
                    deleverage_order: 1,
                    ..backtested()
                },
            ),
        ),
        (
            "riskier settings wait for the delay",
            SettingsChanged::new(
                &ACCOUNT,
                3,
                at(NOW + 120),
                SettingsChange::Scheduled,
                NOW + 120 + delay,
                riskier,
            ),
        ),
        (
            "pending settings are applied after the delay",
            SettingsChanged::new(
                &ACCOUNT,
                4,
                at(NOW + 120 + delay + 5),
                SettingsChange::AppliedAfterDelay,
                NOW + 120 + delay,
                riskier,
            ),
        ),
        ("a change value this reader does not know", unknown_change),
        ("every field zero but the version", zero()),
        ("every field at its largest", largest()),
        ("every signed field at its smallest", smallest()),
    ];
    cases
        .iter()
        .map(|(case, event)| {
            json!({
                "case": case,
                "data": hex(&data(event)),
                "event": settings_changed_json(event, &[]),
            })
        })
        .collect()
}

fn zero() -> SettingsChanged {
    let mut event = SettingsChanged::new(
        &[0; 32],
        0,
        Now {
            slot: 0,
            unix_timestamp: 0,
        },
        SettingsChange::Created,
        0,
        SettingsData::ZERO,
    );
    event.change = 0;
    event
}

fn largest() -> SettingsChanged {
    let mut event = SettingsChanged::new(
        &[0xFF; 32],
        u64::MAX,
        Now {
            slot: u64::MAX,
            unix_timestamp: i64::MAX,
        },
        SettingsChange::AppliedAfterDelay,
        i64::MAX,
        json::largest(),
    );
    event.change = u8::MAX;
    event
}

fn smallest() -> SettingsChanged {
    SettingsChanged::new(
        &ACCOUNT,
        1,
        at(i64::MIN),
        SettingsChange::Scheduled,
        i64::MIN,
        SettingsData {
            return_threshold: i64::MIN.into(),
            ..backtested()
        },
    )
}

/// A known event with a newer version: the reader decodes the fields it knows and keeps the
/// rest.
fn newer() -> Vec<Value> {
    let event = SettingsChanged::new(
        &ACCOUNT,
        9,
        at(NOW),
        SettingsChange::Scheduled,
        NOW + 3_600,
        backtested(),
    );
    [
        (
            "SettingsChanged version 2 with three more bytes",
            2,
            &[0xAA, 0xBB, 0xCC][..],
        ),
        ("SettingsChanged version 2, as long as version 1", 2, &[]),
        ("SettingsChanged version 255 with one more byte", 255, &[0]),
    ]
    .iter()
    .map(|&(case, version, rest)| {
        let mut newer = event;
        newer.header.version = version;
        json!({
            "case": case,
            "data": hex(&[data(&newer).as_slice(), rest].concat()),
            "event": settings_changed_json(&newer, rest),
        })
    })
    .collect()
}

/// Events of a type the reader does not know: the discriminator, the version and every byte
/// after the tag.
fn unknown() -> Vec<Value> {
    let discriminator = sha256_prefix("event:NotYetDefined");
    [
        (
            "an event type defined later",
            1,
            (0..40).collect::<Vec<u8>>(),
        ),
        (
            "an event type defined later, with nothing after its version",
            3,
            Vec::new(),
        ),
    ]
    .iter()
    .map(|(case, version, body)| {
        let event = [&discriminator[..], &[*version], body].concat();
        json!({
            "case": case,
            "data": hex(&[&events::TAG[..], &event].concat()),
            "unknown": {
                "discriminator": hex(&discriminator),
                "version": version,
                "bytes": hex(&event),
            },
        })
    })
    .collect()
}

/// Data that is not an event, or not a well-formed one: a reader rejects all of it.
fn rejected() -> Vec<Value> {
    let event = SettingsChanged::new(
        &ACCOUNT,
        1,
        at(NOW),
        SettingsChange::Created,
        NOW,
        backtested(),
    );
    let full = data(&event);
    let mut wrong_tag = full.clone();
    wrong_tag[7] ^= 1;
    let mut version_zero = event;
    version_zero.header.version = 0;
    let mut newer_but_short = event;
    newer_but_short.header.version = 2;
    let update_settings = [&[0x10][..], bytemuck::bytes_of(&backtested())].concat();
    let cases: [(&str, Vec<u8>); 10] = [
        ("nothing", Vec::new()),
        ("an instruction to the program", update_settings),
        ("the first byte of the tag", events::TAG[..1].to_vec()),
        ("the tag with its last byte changed", wrong_tag),
        ("the tag alone", events::TAG.to_vec()),
        (
            "the tag and a discriminator without a version",
            full[..16].to_vec(),
        ),
        (
            "SettingsChanged version 1 one byte short",
            full[..full.len() - 1].to_vec(),
        ),
        (
            "SettingsChanged version 1 with one byte more",
            [&full[..], &[0]].concat(),
        ),
        (
            "SettingsChanged version 0, which never existed",
            data(&version_zero),
        ),
        (
            "SettingsChanged version 2 shorter than version 1",
            data(&newer_but_short)[..full.len() - 1].to_vec(),
        ),
    ];
    cases
        .iter()
        .map(|(case, bytes)| json!({ "case": case, "data": hex(bytes) }))
        .collect()
}

/// The instruction data that emits `event`, as the program builds it.
fn data<E: Event>(event: &E) -> Vec<u8> {
    let (buffer, len) = events::data(event);
    let data = buffer[..len].to_vec();
    assert_eq!(
        data,
        [&events::TAG[..], bytemuck::bytes_of(event)].concat(),
        "the data is the tag and the event"
    );
    data
}

/// What a reader decodes `event` to. `rest` are the bytes after the fields it knows.
fn settings_changed_json(event: &SettingsChanged, rest: &[u8]) -> Value {
    let header = &event.header;
    assert_eq!(header.discriminator, SettingsChanged::DISCRIMINATOR);
    let mut value = json!({
        "name": SettingsChanged::NAME,
        "version": header.version,
        "account": key(&header.account),
        "seq": header.seq.get().to_string(),
        "slot": header.slot.get().to_string(),
        "unixTimestamp": header.unix_timestamp.get().to_string(),
        "change": match event.change {
            1 => json!("created"),
            2 => json!("applied"),
            3 => json!("scheduled"),
            4 => json!("appliedAfterDelay"),
            other => json!(other),
        },
        "effectiveAt": event.effective_at.get().to_string(),
        "settings": json::settings(&event.settings),
    });
    if !rest.is_empty() || header.version != SettingsChanged::VERSION {
        value["rest"] = json!(hex(rest));
    }
    value
}

fn sha256_prefix(text: &str) -> [u8; 8] {
    Sha256::digest(text.as_bytes())[..8].try_into().unwrap()
}

// Reference ---------------------------------------------------------------------------------

/// `docs/reference/events.md`.
pub(crate) fn reference() -> String {
    let places = |name: &str| crate::place(name, "events.md");
    let mut text = markdown::title("Events");
    writeln!(
        text,
        "\n{}",
        markdown::block(SOURCE.module("events.rs"), &places)
    )
    .unwrap();
    assert_eq!(
        SOURCE.constant("AUTHORITY_BUMP"),
        u64::from(events::AUTHORITY_BUMP)
    );
    text.push_str(&markdown::constants(
        "##",
        [
            ("TAG", markdown::bytes(&events::TAG)),
            ("AUTHORITY", format!("`{}`", key(&events::AUTHORITY))),
            (
                "AUTHORITY_SEED",
                format!("`\"{}\"`", String::from_utf8_lossy(events::AUTHORITY_SEED)),
            ),
            ("AUTHORITY_BUMP", events::AUTHORITY_BUMP.to_string()),
        ],
        &places,
    ));
    text.push_str(&event::<SettingsChanged>(&["SettingsChange"], &places));
    text
}

/// The section of event `E`: what it is, its bytes after the tag, and the values of
/// `enumerations`, the ones its fields hold.
fn event<E: Event>(enumerations: &[&str], places: Places<'_>) -> String {
    let tag = Field {
        path: "tag".to_owned(),
        offset: 0,
        size: events::TAG.len(),
        ty: FieldType::Bytes,
        doc: "[`TAG`].".to_owned(),
    };
    let mut fields = vec![tag];
    fields.extend(
        SOURCE
            .layout(E::NAME, size_of::<E>())
            .into_iter()
            .map(|field| Field {
                offset: field.offset + events::TAG.len(),
                ..field
            }),
    );
    let mut text = format!(
        "\n## `{}`\n\n{}\n\n- **Discriminator:** {}, the first eight bytes of \
         sha256(\"event:{}\").\n- **Version:** {}.\n- **Size:** {} bytes with the tag.\n\n{}",
        E::NAME,
        markdown::block(SOURCE.doc(E::NAME), places),
        markdown::bytes(&E::DISCRIMINATOR),
        E::NAME,
        E::VERSION,
        events::TAG.len() + size_of::<E>(),
        markdown::layout(&fields, 0, places),
    );
    for name in enumerations {
        text.push_str(&markdown::enumeration(name, places));
    }
    text
}
