//! The section of `docs/reference/venues.md` on Kamino: the fields of the obligation and its
//! debt reserve the autopilot's decision reads, at klend's offsets, and the arithmetic it takes
//! them through (`src/venues/kamino/decision.rs`).
//!
//! Each offset is `klend-interface`'s, the compiler checks each field's type, and the program's
//! own tests check its reads at the same offsets.

use std::fmt::Write;
use std::mem::offset_of;

use ballast_program::venues::kamino::PriceChecks;
use ballast_program::venues::kamino::obligation::OBLIGATION_DISCRIMINATOR;
use ballast_program::venues::kamino::reserve::RESERVE_DISCRIMINATOR;
use klend_interface::state::{Obligation, PodU128, Reserve};

use crate::markdown::{self, Places};
use crate::source::SOURCE;

/// The file of the decision's arithmetic, from `src/`.
const DECISION: &str = "venues/kamino/decision.rs";

/// The bytes before klend's struct in each of its accounts: the discriminator.
const DISCRIMINATOR: usize = 8;

/// The arithmetic, in the order the decision takes it: each function's or type's name in
/// [`DECISION`], and the functions of a type that the page shows with it.
const ARITHMETIC: [(&str, &[&str]); 9] = [
    ("decision_health", &[]),
    ("no_position", &[]),
    ("borrow_factor_sf", &[]),
    ("Weight", &["new", "units"]),
    ("in_units", &[]),
    ("with_room", &[]),
    (
        "ReserveRoom",
        &[
            "max_debt",
            "below_borrow_limit",
            "free_liquidity",
            "queued_liquidity",
            "total_supply_sf",
            "below_utilization_limit",
            "below_outside_limit",
        ],
    ),
    ("WithdrawalCap", &["room"]),
    ("OriginationFee", &["debt_of", "receivable"]),
];

/// A field of klend's the decision reads.
struct KlendField {
    /// Its path in klend's struct of the account, such as `liquidity.market_price_sf`.
    path: String,
    /// Its offset from the account's first byte.
    offset: usize,
    size: usize,
    /// Its type as a reader of the bytes knows it.
    ty: &'static str,
}

/// klend's field `$path` of `$account`, the struct of the account, of the type `$ty`, which
/// the compiler checks.
macro_rules! klend {
    ($account:ty, $ty:ty, $($path:ident).+) => {
        KlendField {
            path: [$(stringify!($path)),+].join("."),
            offset: DISCRIMINATOR + offset_of!($account, $($path).+),
            size: size_of_field::<$account, $ty>(|account| &account.$($path).+),
            ty: scalar(stringify!($ty)),
        }
    };
}

/// A row of the table: the accounts, klend's fields of theirs the decision reads as one value,
/// and the doc of that value in the program.
struct Row {
    account: &'static str,
    fields: Vec<KlendField>,
    doc: &'static str,
}

/// The section.
pub(super) fn section(places: Places<'_>) -> String {
    assert_eq!(RESERVE_DISCRIMINATOR.len(), DISCRIMINATOR);
    assert_eq!(OBLIGATION_DISCRIMINATOR.len(), DISCRIMINATOR);
    let mut text = format!(
        "\n## Kamino's obligation and reserve\n\n{}\n\n### The fields the decision reads\n\n\
         The obligation's and its debt reserve's fields, as klend's refresh leaves them in the \
         slot: at their offsets from the account's first byte, klend's discriminator of {} \
         bytes included, in the layout of `klend-interface` at the revision \
         `programs/ballast/Cargo.toml` pins. The debt reserve is the one the venue's \
         configuration names ([`KaminoConfig`](accounts.md#kaminoconfig)). Integers are \
         little-endian. {}\n\n{}",
        markdown::block(SOURCE.module(DECISION), places),
        DISCRIMINATOR,
        markdown::cell(SOURCE.doc_in(DECISION, "SF_BITS"), places),
        markdown::table(
            ["Account", "Offset", "Size", "Field", "Type", "What it is"],
            rows().iter().map(|row| table_row(row, places)),
        ),
    );
    text.push_str(&price_checks(places));
    text.push_str("\n### The arithmetic\n");
    for (name, functions) in ARITHMETIC {
        write!(
            text,
            "\n#### `{name}`\n\n{}\n",
            markdown::block(
                &markdown::with_sections(SOURCE.doc_in(DECISION, name)),
                places
            )
        )
        .unwrap();
        for function in functions {
            let path = format!("{name}::{function}");
            write!(
                text,
                "\n**`{path}`**: {}\n",
                markdown::block(
                    &markdown::with_sections(SOURCE.doc_in(DECISION, &path)),
                    places
                )
            )
            .unwrap();
        }
    }
    text
}

/// The fields, the obligation's first, then the reserve's in klend's order.
fn rows() -> Vec<Row> {
    [obligation_rows(), liquidity_rows(), config_rows()]
        .into_iter()
        .flatten()
        .collect()
}

/// A row of `fields` of `account`'s, read as the value `doc` documents.
fn row(account: &'static str, fields: Vec<KlendField>, doc: &'static str) -> Row {
    Row {
        account,
        fields,
        doc,
    }
}

/// The last update both accounts share, then the obligation's values.
fn obligation_rows() -> Vec<Row> {
    assert_eq!(
        offset_of!(Obligation, last_update),
        offset_of!(Reserve, last_update)
    );
    let both = "obligation, debt reserve";
    let update = |field| SOURCE.field_doc("LastUpdate", field);
    let values = |field| SOURCE.field_doc("Values", field);
    vec![
        row(
            both,
            vec![klend!(Obligation, u64, last_update.slot)],
            update("slot"),
        ),
        row(
            both,
            vec![klend!(Obligation, u8, last_update.stale)],
            update("stale"),
        ),
        row(
            both,
            vec![klend!(Obligation, u8, last_update.price_status)],
            update("price_status"),
        ),
        row(
            "obligation",
            vec![klend!(Obligation, PodU128, deposited_value_sf)],
            values("deposited_value_sf"),
        ),
        row(
            "obligation",
            vec![klend!(
                Obligation,
                PodU128,
                borrow_factor_adjusted_debt_value_sf
            )],
            values("borrow_factor_adjusted_debt_value_sf"),
        ),
        row(
            "obligation",
            vec![klend!(Obligation, PodU128, allowed_borrow_value_sf)],
            values("allowed_borrow_value_sf"),
        ),
        row(
            "obligation",
            vec![klend!(Obligation, PodU128, unhealthy_borrow_value_sf)],
            values("unhealthy_borrow_value_sf"),
        ),
        row(
            "obligation",
            vec![klend!(Obligation, u8, elevation_group)],
            SOURCE.doc("Obligation::in_elevation_group"),
        ),
    ]
}

/// The reserve's liquidity and collateral.
fn liquidity_rows() -> Vec<Row> {
    let reserve = "debt reserve";
    let room = |field| SOURCE.field_doc("ReserveRoom", field);
    vec![
        row(
            reserve,
            vec![klend!(Reserve, u64, liquidity.total_available_amount)],
            room("available_amount"),
        ),
        row(
            reserve,
            vec![klend!(Reserve, PodU128, liquidity.borrowed_amount_sf)],
            room("borrowed_amount_sf"),
        ),
        row(
            reserve,
            vec![klend!(Reserve, PodU128, liquidity.market_price_sf)],
            SOURCE.doc("Reserve::market_price_sf"),
        ),
        row(
            reserve,
            vec![klend!(Reserve, u64, liquidity.mint_decimals)],
            SOURCE.doc("Reserve::mint_decimals"),
        ),
        row(
            reserve,
            vec![
                klend!(Reserve, PodU128, liquidity.accumulated_protocol_fees_sf),
                klend!(Reserve, PodU128, liquidity.accumulated_referrer_fees_sf),
                klend!(Reserve, PodU128, liquidity.pending_referrer_fees_sf),
            ],
            room("fees_sf"),
        ),
        row(
            reserve,
            vec![klend!(Reserve, u64, collateral.mint_total_supply)],
            room("collateral_supply"),
        ),
    ]
}

/// The reserve's configuration, what it has lent outside elevation groups, and its withdrawal
/// queue.
fn config_rows() -> Vec<Row> {
    let reserve = "debt reserve";
    let room = |field| SOURCE.field_doc("ReserveRoom", field);
    let cap = |field| SOURCE.field_doc("WithdrawalCap", field);
    vec![
        row(
            reserve,
            vec![klend!(Reserve, u64, config.fees.origination_fee_sf)],
            SOURCE.doc("OriginationFee"),
        ),
        row(
            reserve,
            vec![klend!(Reserve, u64, config.borrow_factor_pct)],
            SOURCE.doc("Reserve::borrow_factor_pct"),
        ),
        row(
            reserve,
            vec![klend!(Reserve, u64, config.borrow_limit)],
            room("borrow_limit"),
        ),
        row(
            reserve,
            vec![klend!(
                Reserve,
                i64,
                config.debt_withdrawal_cap.config_capacity
            )],
            cap("capacity"),
        ),
        row(
            reserve,
            vec![klend!(
                Reserve,
                i64,
                config.debt_withdrawal_cap.current_total
            )],
            cap("current_total"),
        ),
        row(
            reserve,
            vec![klend!(
                Reserve,
                u64,
                config.debt_withdrawal_cap.last_interval_start_timestamp
            )],
            cap("interval_start"),
        ),
        row(
            reserve,
            vec![klend!(
                Reserve,
                u64,
                config.debt_withdrawal_cap.config_interval_length_seconds
            )],
            cap("interval_seconds"),
        ),
        row(
            reserve,
            vec![klend!(
                Reserve,
                u8,
                config.utilization_limit_block_borrowing_above_pct
            )],
            room("utilization_limit_pct"),
        ),
        row(
            reserve,
            vec![
                klend!(Reserve, u64, config.borrow_limit_outside_elevation_group),
                klend!(Reserve, u64, borrowed_amount_outside_elevation_group),
            ],
            room("outside_elevation_groups"),
        ),
        row(
            reserve,
            vec![klend!(
                Reserve,
                u64,
                withdraw_queue.queued_collateral_amount
            )],
            room("queued_collateral"),
        ),
    ]
}

/// A row as the table shows it: a value read from several fields gives each field's offset and
/// size, in order.
fn table_row(row: &Row, places: Places<'_>) -> [String; 6] {
    let [first, rest @ ..] = row.fields.as_slice() else {
        panic!("a row of no field");
    };
    assert!(
        rest.iter().all(|field| field.ty == first.ty),
        "one value is read from fields of one type"
    );
    let each = |cell: fn(&KlendField) -> String| {
        row.fields.iter().map(cell).collect::<Vec<_>>().join(", ")
    };
    [
        row.account.to_owned(),
        each(|field| field.offset.to_string()),
        each(|field| field.size.to_string()),
        each(|field| format!("`{}`", field.path)),
        first.ty.to_owned(),
        markdown::cell(row.doc, places),
    ]
}

/// The checks of [`PriceChecks`], which `last_update.price_status` records: each one's bits,
/// from the compiled program, and its doc.
fn price_checks(places: Places<'_>) -> String {
    let checks = [
        ("LOADED", PriceChecks::LOADED),
        ("AGE", PriceChecks::AGE),
        ("TWAP", PriceChecks::TWAP),
        ("TWAP_AGE", PriceChecks::TWAP_AGE),
        ("HEURISTIC", PriceChecks::HEURISTIC),
        ("USAGE_ALLOWED", PriceChecks::USAGE_ALLOWED),
        ("ALL", PriceChecks::ALL),
        ("LIQUIDATION", PriceChecks::LIQUIDATION),
    ];
    format!(
        "\n#### `PriceChecks`\n\n{}\n\n{}",
        markdown::block(SOURCE.doc("PriceChecks"), places),
        markdown::table(
            ["Check", "Bits", "What it is"],
            checks.map(|(name, checks)| {
                let bits = checks.bits();
                [
                    format!("`{name}`"),
                    format!("{bits} (`{bits:#08b}`)"),
                    markdown::cell(SOURCE.doc(&format!("PriceChecks::{name}")), places),
                ]
            }),
        )
    )
}

/// The size of the field `field` reads: the compiler checks its type is `T`.
fn size_of_field<A, T>(_field: fn(&A) -> &T) -> usize {
    size_of::<T>()
}

/// A type of klend's as a reader of the bytes knows it.
fn scalar(ty: &'static str) -> &'static str {
    match ty {
        "PodU128" => "u128",
        ty => ty,
    }
}
