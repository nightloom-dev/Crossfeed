//! Accounts (ADR 0004): `vectors/accounts.json`, for the readers of Ballast accounts in the
//! SDK and the indexer, and `docs/reference/accounts.md`.
//!
//! The first accounts are the program's own work: the one `create_account` leaves, then the
//! one `update_settings` leaves after it, both from the host harness. The others are built by
//! hand where no instruction reaches yet, such as open venues. A reader decodes each account
//! exactly, and refuses what the program refuses as a Ballast account, which the harness
//! checks for every refused case.
//!
//! A venue's configuration is decoded by its adapter's layout ([`KaminoConfig`],
//! [`PhoenixConfig`]) when the reader knows the venue and the layout's version, and stays
//! bytes otherwise, as the program refuses to read it.

use std::fmt::Write;
use std::mem::offset_of;

use ballast_math::{Mode, Settings};
use ballast_program::error::BallastError;
use ballast_program::state::{
    AutopilotWithdrawal, BallastAccount, DISCRIMINATOR, PendingSettings, PendingWithdrawal, SEED,
    SettingsData, VENUE_CONFIG_LEN, VERSION, VenueConfig, VenueKind, VenueRole, VenueSlot,
};
use ballast_program::venues::kamino::{self, KaminoConfig};
use ballast_program::venues::phoenix::{PhoenixConfig, PhoenixMarket, address as phoenix};
use bytemuck::Zeroable;
use pinocchio::program_error::ProgramError;
use pinocchio::pubkey::Pubkey;
use serde_json::{Value, json};
use solana_address::Address;

use crate::common::fixtures::{
    OWNER, address, create_account, event_authority, nothing_at, owner, program, settings,
    system_program, update_settings,
};
use crate::common::{Account, Entry, TestEnv, run};
use crate::json::{self, hex, key};
use crate::markdown;
use crate::source::SOURCE;

/// A time in the fixtures: 2025-12-06.
const NOW: i64 = 1_765_000_000;

/// `vectors/accounts.json`.
pub(crate) fn vectors() -> String {
    json::file(
        &json::about("Golden vectors for readers of Ballast accounts (ADR 0004)"),
        &[("length", json!(BallastAccount::LEN))],
        &[("accounts", accounts()), ("rejected", rejected())],
    )
}

fn accounts() -> Vec<Value> {
    let created = created();
    let pending = updated(&created);

    let mut venues = created;
    venues.open_venue(&kamino_config()).unwrap();
    venues.open_venue(&phoenix_config()).unwrap();

    let mut unknown_layouts = created;
    unknown_layouts.lending = slot(VenueKind::Kamino as u8, 2, |at| at);
    unknown_layouts.trading = slot(VenueKind::Phoenix as u8, 9, |_| 0xEE);

    let mut unknown_venue = created;
    unknown_venue.lending = slot(9, 1, |_| 0x11);

    // `repay_lending`'s tag (ADR 0009) asked for 25 USDC.
    let mut withdrawing = venues;
    withdrawing.withdrawal = PendingWithdrawal::asked(25_000_000, 477_098_085, 0x42);
    // `finish_withdrawal` missed its payout 50 slots later.
    let mut unpaid = venues;
    unpaid.withdrawal = PendingWithdrawal::of(&AutopilotWithdrawal {
        unpaid_since: Some(477_098_135),
        ..AutopilotWithdrawal::asked(25_000_000, 477_098_085, 0x42)
    });

    let mut reserved = venues;
    reserved.reserved_header = [0xAA; 4];
    reserved.lending.reserved = [0xBB; 6];
    reserved.trading.reserved = [0xCC; 6];
    reserved.withdrawal.reserved = [0xDA; 7];
    reserved.reserved = [0xDD; 323];
    reserved.lending.config[offset_of!(KaminoConfig, reserved)..].fill(0xEE);
    reserved.trading.config[offset_of!(PhoenixConfig, reserved)..].fill(0xEF);
    assert_eq!(account_json(&reserved), account_json(&venues));

    let mut largest = BallastAccount::new([0xFF; 32], u16::MAX, u8::MAX, json::largest());
    largest.pending = PendingSettings::scheduled(json::largest(), i64::MAX);
    largest.event_count = u64::MAX.into();
    largest.withdrawal = PendingWithdrawal::of(&AutopilotWithdrawal {
        unpaid_since: Some(u64::MAX),
        ..AutopilotWithdrawal::asked(u64::MAX, u64::MAX, u8::MAX)
    });

    let mut smallest = created;
    let earliest = SettingsData {
        return_threshold: i64::MIN.into(),
        ..created.settings
    };
    smallest.pending = PendingSettings::scheduled(earliest, i64::MIN);

    [
        (
            "the account create_account leaves: settings in force, nothing pending, no venue open",
            created,
        ),
        (
            "the same account after update_settings with riskier settings: they are pending",
            pending,
        ),
        (
            "both venues open: a reader decodes each configuration by its venue's layout",
            venues,
        ),
        (
            "configurations in layout versions this reader does not know stay bytes",
            unknown_layouts,
        ),
        (
            "a venue this reader does not know stays a number",
            unknown_venue,
        ),
        (
            "a withdrawal the autopilot asked for and has not finished",
            withdrawing,
        ),
        (
            "the same withdrawal after finish_withdrawal missed its payout",
            unpaid,
        ),
        (
            "reserved bytes are not read: later fields that take them read zero as their default",
            reserved,
        ),
        ("every number at its largest", largest),
        ("every signed number at its smallest", smallest),
    ]
    .iter()
    .map(|(case, account)| {
        json!({
            "case": case,
            "data": hex(bytemuck::bytes_of(account)),
            "account": account_json(account),
        })
    })
    .collect()
}

/// What a reader decodes `account` to.
fn account_json(account: &BallastAccount) -> Value {
    json!({
        "version": account.version,
        "bump": account.bump,
        "index": account.index.get(),
        "owner": key(&account.owner),
        "settings": json::settings(&account.settings),
        "pending": account.pending.get().map(|(settings, effective_at)| json!({
            "effectiveAt": effective_at.to_string(),
            "settings": json::settings(&settings),
        })),
        "lending": slot_json(&account.lending),
        "trading": slot_json(&account.trading),
        "eventCount": account.event_count.get().to_string(),
        "withdrawal": account.withdrawal.get().map(|withdrawal| json!({
            "amount": withdrawal.amount.to_string(),
            "slot": withdrawal.slot.to_string(),
            "unpaidSince": withdrawal.unpaid_since.map(|slot| slot.to_string()),
            "remedy": withdrawal.remedy,
        })),
    })
}

/// A venue slot: `null` while it is empty.
fn slot_json(slot: &VenueSlot) -> Value {
    let venue = match slot.kind() {
        Ok(None) => return Value::Null,
        Ok(Some(VenueKind::Kamino)) => json!("kamino"),
        Ok(Some(VenueKind::Phoenix)) => json!("phoenix"),
        Err(_) => json!(slot.kind),
    };
    json!({
        "venue": venue,
        "configVersion": slot.config_version,
        "config": config_json(slot),
    })
}

/// A venue's configuration as a reader decodes it: its fields, for a venue and a layout
/// version the reader knows, as the program reads them; its bytes otherwise.
fn config_json(slot: &VenueSlot) -> Value {
    if let Ok(config) = slot.config::<KaminoConfig>() {
        return json!({
            "lendingMarket": key(&config.lending_market),
            "obligation": key(&config.obligation),
            "collateralReserve": key(&config.collateral_reserve),
            "debtReserve": key(&config.debt_reserve),
        });
    }
    if let Ok(config) = slot.config::<PhoenixConfig>() {
        let markets: Vec<Value> = config
            .markets()
            .map(|market| {
                json!({
                    "orderbook": key(&market.orderbook),
                    "splines": key(&market.splines),
                    "assetId": market.asset_id(),
                })
            })
            .collect();
        return json!({
            "traderAccount": key(&config.trader_account),
            "markets": markets,
        });
    }
    json!(hex(&slot.config))
}

/// The Kamino venue of the owner's first account: Kamino's JLP market and its reserves, and
/// the obligation klend creates for the account's PDA there, its default (tag 0, id 0).
fn kamino_config() -> KaminoConfig {
    let (pda, _) = address(&OWNER, 0);
    let obligation = program_address(
        &[&[0], &[0], &pda, &kamino::JLP_MARKET, &[0; 32], &[0; 32]],
        &kamino::KLEND_PROGRAM_ID,
    );
    KaminoConfig::new(
        kamino::JLP_MARKET,
        obligation,
        kamino::JLP_RESERVE,
        kamino::USDC_RESERVE,
    )
}

/// The Phoenix venue of the owner's first account: the trader account Phoenix keeps for the
/// account's PDA, and two of mainnet's markets (`fork/accounts.toml`), SOL and ETH, which
/// leave the third entry zero.
fn phoenix_config() -> PhoenixConfig {
    let (pda, _) = address(&OWNER, 0);
    let trader = program_address(
        &[
            phoenix::TRADER_SEED,
            &pda,
            &[phoenix::TRADER_PDA_INDEX, phoenix::TRADER_SUBACCOUNT],
        ],
        &phoenix::ETERNAL,
    );
    let market = |orderbook: &str, asset_id| {
        let orderbook = Address::from_str_const(orderbook).to_bytes();
        let splines = program_address(&[b"spline", &orderbook], &phoenix::ETERNAL);
        PhoenixMarket::new(orderbook, splines, asset_id)
    };
    PhoenixConfig::new(
        trader,
        &[
            market("71Si24E4uc3oCaPbPZTozC1ptSNNqygjjebxSmErSsC2", 0),
            market("9u7aqptdRFbsnnoHtjK13E5JkeM14EW5fAKTRPidVF88", 2),
        ],
    )
    .unwrap()
}

/// The program address of `seeds` under `program`, as the Solana SDK finds it.
fn program_address(seeds: &[&[u8]], program: &Pubkey) -> Pubkey {
    Address::find_program_address(seeds, &Address::new_from_array(*program))
        .0
        .to_bytes()
}

/// A slot holding venue `kind`, its configuration of `version` with byte `i` set to
/// `byte(i)`.
fn slot(kind: u8, version: u8, byte: impl Fn(u8) -> u8) -> VenueSlot {
    let mut config = [0; VENUE_CONFIG_LEN];
    for (at, value) in (0..=u8::MAX).zip(&mut config) {
        *value = byte(at);
    }
    VenueSlot {
        kind,
        config_version: version,
        config,
        ..VenueSlot::zeroed()
    }
}

/// The owner's first account as `create_account` leaves it.
fn created() -> BallastAccount {
    let (address, _) = address(&OWNER, 0);
    let entries = [
        owner().writable(),
        nothing_at(address),
        system_program(),
        event_authority(),
        program(),
    ]
    .map(Entry::from);
    let outcome = run(&entries, &create_account(0, &settings()), &TestEnv::at(NOW));
    assert_eq!(outcome.result, Ok(()));
    bytemuck::pod_read_unaligned(&outcome.accounts[1].data)
}

/// `account` after `update_settings` with protection off, which waits for the delay.
fn updated(account: &BallastAccount) -> BallastAccount {
    let riskier = Settings {
        mode: Mode::Off,
        ..settings()
    };
    let outcome = update(bytemuck::bytes_of(account), &update_settings(&riskier));
    assert_eq!(outcome.result, Ok(()));
    let updated: BallastAccount = bytemuck::pod_read_unaligned(&outcome.accounts[1].data);
    assert!(updated.pending.get().is_some(), "the change waits");
    updated
}

/// Runs `data`, an `update_settings`, by the owner on an account that holds `account`.
fn update(account: &[u8], data: &[u8]) -> crate::common::Outcome {
    let (address, _) = address(&OWNER, 0);
    let account = Account::owned(address, ballast_program::ID, account.to_vec()).writable();
    let entries = [owner(), account, event_authority(), program()].map(Entry::from);
    run(&entries, data, &TestEnv::at(NOW + 60))
}

/// Data the program refuses as a Ballast account, with its error.
fn rejected() -> Vec<Value> {
    let created = bytemuck::bytes_of(&created()).to_vec();
    let version = offset_of!(BallastAccount, version);
    let last = DISCRIMINATOR.len() - 1;
    let with = |at: usize, byte: u8| {
        let mut data = created.clone();
        data[at] = byte;
        data
    };
    let cases = [
        (
            "one byte short",
            created[..created.len() - 1].to_vec(),
            BallastError::WrongAccountType,
        ),
        (
            "one byte more",
            [&created[..], &[0]].concat(),
            BallastError::WrongAccountType,
        ),
        (
            "all zero: allocated, never written",
            vec![0; BallastAccount::LEN],
            BallastError::WrongAccountType,
        ),
        (
            "another discriminator: its last byte changed",
            with(last, DISCRIMINATOR[last] ^ 1),
            BallastError::WrongAccountType,
        ),
        (
            "layout version 2, which this reader does not know",
            with(version, 2),
            BallastError::UnsupportedAccountVersion,
        ),
        (
            "layout version 0, which never existed",
            with(version, 0),
            BallastError::UnsupportedAccountVersion,
        ),
    ];
    let unchanged = update_settings(&settings());
    cases
        .iter()
        .map(|(case, data, error)| {
            let outcome = update(data, &unchanged);
            assert_eq!(outcome.result, Err(ProgramError::from(*error)), "{case}");
            json!({ "case": case, "data": hex(data), "error": format!("{error:?}") })
        })
        .collect()
}

// Reference ---------------------------------------------------------------------------------

/// `docs/reference/accounts.md`.
pub(crate) fn reference() -> String {
    let places = |name: &str| crate::place(name, "accounts.md");
    let mut text = markdown::title("Accounts");
    writeln!(
        text,
        "\n{}\n\n## `BallastAccount`\n\n{}\n\nOwned by this program, `{}`, and {} bytes long.",
        markdown::block(SOURCE.module("state/mod.rs"), &places),
        markdown::block(SOURCE.doc("BallastAccount"), &places),
        key(&ballast_program::ID),
        BallastAccount::LEN,
    )
    .unwrap();
    assert_eq!(SOURCE.constant("VERSION"), u64::from(VERSION));
    text.push_str(&markdown::constants(
        "###",
        [
            ("SEED", format!("`\"{}\"`", String::from_utf8_lossy(SEED))),
            (
                "DISCRIMINATOR",
                format!(
                    "`\"{}\"`: {}",
                    String::from_utf8_lossy(&DISCRIMINATOR),
                    markdown::bytes(&DISCRIMINATOR)
                ),
            ),
            ("VERSION", VERSION.to_string()),
        ],
        &places,
    ));
    writeln!(
        text,
        "\n### Layout\n\n{}",
        markdown::layout(
            &SOURCE.layout("BallastAccount", BallastAccount::LEN),
            0,
            &places
        )
    )
    .unwrap();
    text.push_str(&markdown::enumeration("VenueKind", &places));
    writeln!(
        text,
        "\n## Venue configurations\n\n{}",
        markdown::block(SOURCE.module("state/venue.rs"), &places)
    )
    .unwrap();
    text.push_str(&venue_config::<KaminoConfig>(
        "KaminoConfig",
        "venues/kamino/config.rs",
        &places,
    ));
    text.push_str(&venue_config::<PhoenixConfig>(
        "PhoenixConfig",
        "venues/phoenix/config.rs",
        &places,
    ));
    text
}

/// The section of venue configuration `C`, the struct `name` declared in `file`: what its
/// module says of it, its doc, and its layout at its offsets in the account.
fn venue_config<C: VenueConfig>(name: &str, file: &str, places: markdown::Places<'_>) -> String {
    let (slot, at) = match C::KIND.role() {
        VenueRole::Lending => ("lending", offset_of!(BallastAccount, lending)),
        VenueRole::Trading => ("trading", offset_of!(BallastAccount, trading)),
    };
    let base = at + offset_of!(VenueSlot, config);
    format!(
        "\n### `{name}`\n\n{}\n\n{}\n\nVenue `{:?}` (kind {}), layout version {}, in the `{slot}` \
         slot. Offsets are from the account's first byte; the slot's `config` begins at \
         {base}.\n\n{}",
        markdown::block(SOURCE.module(file), places),
        markdown::block(SOURCE.doc(name), places),
        C::KIND,
        C::KIND as u8,
        C::VERSION,
        markdown::layout(&SOURCE.layout(name, size_of::<C>()), base, places),
    )
}
