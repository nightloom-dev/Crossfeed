//! Instructions (ADR 0004): `vectors/instructions.json`, for the SDK's builders, and
//! `docs/reference/instructions.md`.
//!
//! A case is an instruction a builder must produce exactly: its accounts, in order, with their
//! flags, and its data. Every case also runs on the host harness, which must return what the
//! case says: success, or the error the program refuses it with. An encoder writes the bytes
//! of any arguments; checking them is the program's job, and the SDK's before it sends.

use std::fmt::Write;

use ballast_program::error::BallastError;
use ballast_program::events;
use ballast_program::instruction::{AccountSpec, Tag};
use ballast_program::instructions::create_account::CreateAccountArgs;
use ballast_program::state::{
    BallastAccount, PendingSettings, SETTINGS_DELAY_SECONDS, SettingsData,
};
use pinocchio::program_error::ProgramError;
use pinocchio::pubkey::Pubkey;
use serde_json::{Value, json};

use crate::common::fixtures::{
    OWNER, address, event_authority, nothing_at, owner, program, system_program,
};
use crate::common::{Account, Entry, TestEnv, run};
use crate::json::{self, backtested, camel, hex, key, largest};
use crate::markdown::{self, Places};
use crate::source::SOURCE;

/// A time in the fixtures: 2025-12-06.
const NOW: i64 = 1_765_000_000;
/// An owner other than the fixtures'.
const ANOTHER_OWNER: Pubkey = [0xFE; 32];

/// The type of an instruction's arguments, which its data holds after the tag, and its size;
/// `None` for an instruction without arguments.
fn arguments(tag: Tag) -> Option<(&'static str, usize)> {
    match tag {
        Tag::CreateAccount => Some(("CreateAccountArgs", size_of::<CreateAccountArgs>())),
        Tag::UpdateSettings => Some(("SettingsData", size_of::<SettingsData>())),
        Tag::ApplySettings => None,
    }
}

fn arguments_len(tag: Tag) -> usize {
    arguments(tag).map_or(0, |(_, size)| size)
}

/// `vectors/instructions.json`.
pub(crate) fn vectors() -> String {
    json::file(
        &json::about("Golden vectors for builders of Ballast instructions (ADR 0004)"),
        &[
            ("program", json!(key(&ballast_program::ID))),
            ("eventAuthority", json!(key(&events::AUTHORITY))),
        ],
        &[
            (
                "instructions",
                Tag::ALL.iter().map(|&tag| instruction(tag)).collect(),
            ),
            ("addresses", addresses()),
            ("cases", cases()),
        ],
    )
}

/// What a builder of `tag` needs to know: the tag, the accounts and the length of the
/// arguments.
fn instruction(tag: Tag) -> Value {
    json!({
        "name": camel(tag.name()),
        "tag": tag as u8,
        "permissionless": tag.is_permissionless(),
        "accounts": tag.accounts().iter().map(spec).collect::<Vec<_>>(),
        "argumentsLength": arguments_len(tag),
    })
}

fn spec(spec: &AccountSpec) -> Value {
    let mut value = json!({
        "name": camel(spec.name),
        "signer": spec.signer,
        "writable": spec.writable,
    });
    if let Some(address) = spec.address {
        value["address"] = json!(key(&address));
    }
    value
}

/// The addresses of Ballast accounts: the program address of `"account"`, the owner and the
/// index as two little-endian bytes, with the canonical bump.
fn addresses() -> Vec<Value> {
    [
        ("an owner's first account", OWNER, 0),
        ("the same owner's second account", OWNER, 1),
        ("the last account number", OWNER, u16::MAX),
        ("another owner's first account", ANOTHER_OWNER, 0),
    ]
    .iter()
    .map(|&(case, owner, index)| {
        let (address, bump) = address(&owner, index);
        json!({
            "case": case,
            "owner": key(&owner),
            "index": index,
            "address": key(&address),
            "bump": bump,
        })
    })
    .collect()
}

fn cases() -> Vec<Value> {
    let lending_first = SettingsData {
        deleverage_order: 1,
        ..backtested()
    };
    let protection_off = SettingsData {
        mode: 0,
        ..backtested()
    };
    let negative_threshold = SettingsData {
        return_threshold: (-1).into(),
        ..backtested()
    };
    [
        create_account(
            "an owner's first account, with the backtested settings",
            0,
            &backtested(),
            None,
        ),
        create_account("the same owner's second account", 1, &backtested(), None),
        create_account("the last account number", u16::MAX, &backtested(), None),
        create_account(
            "every field of the settings at its largest, which the program refuses",
            0,
            &largest(),
            Some(BallastError::InvalidTradingBand),
        ),
        update_settings(
            "safer settings, in force at once: lending first",
            &lending_first,
            None,
        ),
        update_settings(
            "riskier settings, which wait for the delay: protection off",
            &protection_off,
            None,
        ),
        update_settings(
            "a negative return threshold, which the program refuses",
            &negative_threshold,
            Some(BallastError::NegativeReturnThreshold),
        ),
        apply_settings("pending settings, at the end of their delay"),
    ]
    .iter()
    .map(Case::vector)
    .collect()
}

/// `create_account` of the owner's account number `index` with `settings`.
fn create_account(
    name: &'static str,
    index: u16,
    settings: &SettingsData,
    error: Option<BallastError>,
) -> Case {
    let args = CreateAccountArgs {
        index: index.into(),
        settings: *settings,
    };
    Case {
        name,
        tag: Tag::CreateAccount,
        args: json!({ "index": index, "settings": json::settings(settings) }),
        data: data(Tag::CreateAccount, bytemuck::bytes_of(&args)),
        accounts: vec![
            owner().writable(),
            nothing_at(address(&OWNER, index).0),
            system_program(),
            event_authority(),
            program(),
        ],
        now: NOW,
        error,
    }
}

/// `update_settings` of the owner's first account, with the backtested settings in force.
fn update_settings(
    name: &'static str,
    settings: &SettingsData,
    error: Option<BallastError>,
) -> Case {
    Case {
        name,
        tag: Tag::UpdateSettings,
        args: json!({ "settings": json::settings(settings) }),
        data: data(Tag::UpdateSettings, bytemuck::bytes_of(settings)),
        accounts: vec![
            owner(),
            first_account(PendingSettings::NONE),
            event_authority(),
            program(),
        ],
        now: NOW,
        error,
    }
}

/// `apply_settings` of the owner's first account, which waits for riskier settings.
fn apply_settings(name: &'static str) -> Case {
    let riskier = SettingsData {
        mode: 0,
        ..backtested()
    };
    let effective_at = NOW + SETTINGS_DELAY_SECONDS;
    Case {
        name,
        tag: Tag::ApplySettings,
        args: json!({}),
        data: data(Tag::ApplySettings, &[]),
        accounts: vec![
            first_account(PendingSettings::scheduled(riskier, effective_at)),
            event_authority(),
            program(),
        ],
        now: effective_at,
        error: None,
    }
}

/// The owner's first account, writable, as `create_account` left it, with `pending`.
fn first_account(pending: PendingSettings) -> Account {
    let (key, bump) = address(&OWNER, 0);
    let mut state = BallastAccount::new(OWNER, 0, bump, backtested());
    state.pending = pending;
    state.event_count = 1.into();
    Account::owned(
        key,
        ballast_program::ID,
        bytemuck::bytes_of(&state).to_vec(),
    )
    .writable()
}

/// The data of an instruction: its tag, then its arguments.
fn data(tag: Tag, args: &[u8]) -> Vec<u8> {
    [&[tag as u8], args].concat()
}

/// A case: the instruction, its arguments as the TypeScript API writes them, its data, its
/// accounts as the harness holds them, the time it runs at, and the error the program returns.
struct Case {
    name: &'static str,
    tag: Tag,
    args: Value,
    data: Vec<u8>,
    accounts: Vec<Account>,
    now: i64,
    error: Option<BallastError>,
}

impl Case {
    /// The vector, once the case has run on the harness with the result it states.
    fn vector(&self) -> Value {
        let case = self.name;
        assert_eq!(self.data.len(), 1 + arguments_len(self.tag), "{case}");
        let entries: Vec<Entry> = self.accounts.iter().cloned().map(Entry::from).collect();
        let outcome = run(&entries, &self.data, &TestEnv::at(self.now));
        let expected = self
            .error
            .map_or(Ok(()), |error| Err(ProgramError::from(error)));
        assert_eq!(outcome.result, expected, "{case}");

        let specs = self.tag.accounts();
        assert_eq!(self.accounts.len(), specs.len(), "{case}");
        let accounts: Vec<Value> = self
            .accounts
            .iter()
            .zip(specs)
            .map(|(account, spec)| {
                assert_eq!(
                    (account.signer, account.writable),
                    (spec.signer, spec.writable),
                    "{case}: {}",
                    spec.name
                );
                json!({
                    "name": camel(spec.name),
                    "address": key(&account.key),
                    "signer": spec.signer,
                    "writable": spec.writable,
                })
            })
            .collect();
        let mut vector = json!({
            "case": case,
            "instruction": camel(self.tag.name()),
            "args": self.args,
            "accounts": accounts,
            "data": hex(&self.data),
        });
        if let Some(error) = self.error {
            vector["error"] = json!(format!("{error:?}"));
        }
        vector
    }
}

// Reference ---------------------------------------------------------------------------------

/// `docs/reference/instructions.md`.
pub(crate) fn reference() -> String {
    let places = |name: &str| crate::place(name, "instructions.md");
    let mut text = markdown::title("Instructions");
    writeln!(
        text,
        "\n{}\n\nProgram: `{}`.\n",
        markdown::block(SOURCE.module("instruction.rs"), &places),
        key(&ballast_program::ID),
    )
    .unwrap();
    text.push_str(&markdown::table(
        [
            "Tag",
            "Instruction",
            "Who may call it",
            "Accounts",
            "Bytes of arguments",
        ],
        Tag::ALL.iter().map(|&tag| {
            [
                format!("`0x{:02x}`", tag as u8),
                format!("[`{0}`](#{0})", tag.name()),
                if tag.is_permissionless() {
                    "anyone"
                } else {
                    "the owner"
                }
                .to_owned(),
                tag.accounts().len().to_string(),
                arguments_len(tag).to_string(),
            ]
        }),
    ));
    for &tag in Tag::ALL {
        text.push_str(&section(tag, &places));
    }
    text.push_str(&constants(&places));
    text
}

/// The section of an instruction: its module's doc, its accounts, its arguments.
fn section(tag: Tag, places: Places<'_>) -> String {
    let module = format!("instructions/{}.rs", tag.name());
    // The paragraph that points to the accounts and the arguments gives way to their tables.
    let doc: Vec<&str> = markdown::paragraphs(SOURCE.module(&module))
        .filter(|paragraph| !paragraph.starts_with("Accounts: "))
        .collect();
    let mut text = format!(
        "\n## `{}`\n\nTag `0x{:02x}`.\n\n{}\n\n### Accounts\n\n",
        tag.name(),
        tag as u8,
        markdown::block(&doc.join("\n\n"), places),
    );
    text.push_str(&markdown::table(
        ["#", "Account", "Signs", "Writable", "Address", "What it is"],
        tag.accounts().iter().enumerate().map(|(index, spec)| {
            [
                index.to_string(),
                format!("`{}`", spec.name),
                yes(spec.signer),
                yes(spec.writable),
                spec.address
                    .map_or_else(String::new, |address| format!("`{}`", key(&address))),
                markdown::cell(spec.description, places),
            ]
        }),
    ));
    text.push_str("\n### Arguments\n\n");
    match arguments(tag) {
        Some((ty, size)) => {
            writeln!(text, "`{ty}`: {size} bytes after the tag.\n").unwrap();
            text.push_str(&markdown::layout(&SOURCE.layout(ty, size), 1, places));
        }
        None => text.push_str("None: the data is the tag alone.\n"),
    }
    text
}

fn yes(flag: bool) -> String {
    if flag { "yes" } else { "" }.to_owned()
}

/// The constants the instructions' docs name, with their values from the program.
fn constants(places: Places<'_>) -> String {
    assert_eq!(
        i64::try_from(SOURCE.constant("SETTINGS_DELAY_SECONDS")),
        Ok(SETTINGS_DELAY_SECONDS)
    );
    markdown::constants(
        "##",
        [("SETTINGS_DELAY_SECONDS", SETTINGS_DELAY_SECONDS.to_string())],
        places,
    )
}
