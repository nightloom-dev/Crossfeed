//! `docs/reference/venues.md`: the data of Phoenix the program reads at offsets of its own
//! rather than through an instruction's accounts, for clients that read the same bytes.
//!
//! The offsets are the program's: the queue's are the ranges its reader takes, the return
//! data's the layouts it decodes them with. The program's unit tests check both against
//! Phoenix's crates; here each value the page shows is checked against the compiled program,
//! where the program has it as a value.

use std::fmt::Write;

use ballast_program::venues::phoenix::accounts::Views;
use ballast_program::venues::phoenix::address::{ETERNAL, HAWKEYE, WITHDRAW_QUEUE};
use ballast_program::venues::phoenix::cpi::view_asset_data;
use ballast_program::venues::phoenix::margin::{
    ASSET_MAGIC, ASSET_RETURN_LEN, MARGIN_MAGIC, MARGIN_RETURN_LEN, RETURN_VERSION,
};
use ballast_program::venues::phoenix::queue::{QUEUE_CAPACITY, QUEUE_DISCRIMINANT, QUEUE_LEN};
use phoenix_rise_ix::HawkeyeInstruction;

use crate::json::key;
use crate::markdown::{self, Places};
use crate::source::SOURCE;

/// The page's first paragraphs, before its sections.
const LEAD: &str = "Phoenix's data the program reads at offsets of its own: the withdraw \
                    queue, where it finds the trader's waiting withdrawal, and the return data \
                    of Hawkeye's views, which give it the trader's margin. A client that reads the same bytes at \
                    the same offsets sees what the program sees. The program's tests check \
                    each offset against Phoenix's own crates, `phoenix-rise-accounts` and \
                    `phoenix-rise-ix` 0.15.0.\n\nKamino's obligation and reserve are read in \
                    place too, in klend's own layout as `klend-interface` publishes it.";

/// The file of the withdraw queue's reader, from `src/`.
const QUEUE: &str = "venues/phoenix/queue.rs";
/// The file of the views' decoder.
const MARGIN: &str = "venues/phoenix/margin.rs";

/// `docs/reference/venues.md`.
pub(crate) fn reference() -> String {
    let places = |name: &str| crate::place(name, "venues.md");
    let mut text = markdown::title("Venues");
    writeln!(text, "\n{LEAD}").unwrap();
    text.push_str(&queue(&places));
    text.push_str(&views(&places));
    text
}

/// The section of Phoenix's withdraw queue: its constants, then the offsets the reader takes
/// in the account and in a node.
fn queue(places: Places<'_>) -> String {
    let capacity = SOURCE.constant("QUEUE_CAPACITY");
    let nodes_at = SOURCE.constant("NODES_AT");
    let node_len = SOURCE.constant("NODE_LEN");
    assert_eq!(capacity, u64::from(QUEUE_CAPACITY));
    assert_eq!(QUEUE_LEN as u64, nodes_at + node_len * capacity);
    let (terminal, after_terminal) = SOURCE.range("TERMINAL_STATES");
    let node_state = SOURCE.constant("NODE_STATE");
    let mut text = format!(
        "\n## Phoenix's withdraw queue\n\n{}\n\nThe queue is the account `{}`, owned by \
         Eternal, `{}`, and {QUEUE_LEN} bytes long. Its integers are little-endian and \
         unsigned.\n",
        markdown::block(SOURCE.module(QUEUE), places),
        key(&WITHDRAW_QUEUE),
        key(&ETERNAL),
    );
    text.push_str(&markdown::constants(
        "###",
        [
            ("QUEUE_DISCRIMINANT", markdown::bytes(&QUEUE_DISCRIMINANT)),
            ("QUEUE_CAPACITY", QUEUE_CAPACITY.to_string()),
            ("QUEUE_LEN", QUEUE_LEN.to_string()),
            ("NODE_LEN", node_len.to_string()),
            (
                "TERMINAL_STATES",
                format!("{terminal} to {}", after_terminal - 1),
            ),
        ],
        places,
    ));
    let account = [
        offset(
            0,
            QUEUE_DISCRIMINANT.len() as u64,
            "QUEUE_DISCRIMINANT",
            places,
        ),
        ranged("WITHDRAWAL_FEE", places),
        ranged("ENQUEUEING_FEE", places),
        ranged("HEAD", places),
        ranged("SIZE", places),
        offset(nodes_at, node_len * capacity, "NODES_AT", places),
    ];
    let node = [
        ranged("NODE_NEXT", places),
        ranged("NODE_TRADER", places),
        ranged("NODE_AMOUNT", places),
        offset(node_state, 1, "NODE_STATE", places),
    ];
    write!(
        text,
        "\n### Offsets in the account\n\n{}\n### Offsets in a node\n\nFrom the node's first \
         byte.\n\n{}",
        offsets(account),
        offsets(node),
    )
    .unwrap();
    text
}

/// The section of Hawkeye's views: the accounts and data the program calls them with, the
/// constants of their return data, its layout for each view, and the health the program
/// makes of it.
fn views(places: Places<'_>) -> String {
    assert_eq!(SOURCE.constant("RETURN_VERSION"), u64::from(RETURN_VERSION));
    let [hawkeye, accounts @ ..] = &Views::ACCOUNTS;
    assert_eq!(hawkeye.address, Some(HAWKEYE));
    let asset = view_asset_data(0x0403_0201);
    assert_eq!(
        asset[..8],
        HawkeyeInstruction::ViewMarginForAsset.discriminant()
    );
    assert_eq!(asset[8..], [1, 2, 3, 4, 0, 0, 0, 0]);
    let mut text = format!(
        "\n## Hawkeye's views\n\n{}\n\nHawkeye is `{}`. The program calls both views with \
         these accounts, all read-only, and reads the return data right after each call; \
         return data another program set is refused.\n\n{}\n{}",
        markdown::block(SOURCE.module(MARGIN), places),
        key(&HAWKEYE),
        markdown::table(
            ["#", "Account", "Address", "What it is"],
            accounts.iter().enumerate().map(|(index, spec)| {
                [
                    index.to_string(),
                    format!("`{}`", spec.name),
                    spec.address
                        .map_or_else(String::new, |address| format!("`{}`", key(&address))),
                    markdown::cell(spec.description, places),
                ]
            }),
        ),
        markdown::table(
            ["View", "Data"],
            [
                [
                    "`ViewMargin`".to_owned(),
                    format!(
                        "{}: the discriminant, 8 bytes",
                        markdown::bytes(&HawkeyeInstruction::ViewMargin.discriminant())
                    ),
                ],
                [
                    "`ViewMarginForAsset`".to_owned(),
                    format!(
                        "{}: the discriminant, then the asset id as a `u32`, then 4 zero \
                         bytes; 16 bytes",
                        markdown::bytes(&asset[..8]),
                    ),
                ],
            ],
        ),
    );
    text.push_str(&markdown::constants(
        "###",
        [
            ("RETURN_VERSION", RETURN_VERSION.to_string()),
            ("MARGIN_MAGIC", markdown::bytes(&MARGIN_MAGIC.to_le_bytes())),
            ("MARGIN_RETURN_LEN", MARGIN_RETURN_LEN.to_string()),
            ("ASSET_MAGIC", markdown::bytes(&ASSET_MAGIC.to_le_bytes())),
            ("ASSET_RETURN_LEN", ASSET_RETURN_LEN.to_string()),
        ],
        places,
    ));
    text.push_str(&view(
        "ViewMargin",
        ("MarginLayout", MARGIN_RETURN_LEN, "MARGIN_VERSION_AT"),
        "Margin",
        places,
    ));
    text.push_str(&view(
        "ViewMarginForAsset",
        ("AssetLayout", ASSET_RETURN_LEN, "ASSET_VERSION_AT"),
        "AssetMargin",
        places,
    ));
    writeln!(
        text,
        "\n### The trading health\n\n{}",
        markdown::block(
            before_sections(SOURCE.doc_in(MARGIN, "trading_health")),
            places
        )
    )
    .unwrap();
    text
}

/// The section of `view`'s return data: the struct `layout` of `len` bytes, with its version
/// where the constant `version_at` says the decoder reads it. A field without a doc of its own
/// shows the doc of the field of its name in `decoded`, the struct the decoder fills.
fn view(
    view: &str,
    (layout, len, version_at): (&str, usize, &str),
    decoded: &str,
    places: Places<'_>,
) -> String {
    let mut fields = SOURCE.layout(layout, len);
    for field in &mut fields {
        if field.doc.is_empty() {
            field.doc = SOURCE.field_doc(decoded, &field.path).to_owned();
        }
    }
    let version = fields.iter().find(|field| field.path == "version").unwrap();
    assert_eq!(version.offset as u64, SOURCE.constant(version_at));
    let summary = markdown::paragraphs(SOURCE.doc(layout)).next().unwrap();
    assert!(
        summary.contains(&format!("{len} bytes")),
        "{layout}'s doc gives another length than {len} bytes"
    );
    format!(
        "\n### `{view}`\n\n{}\n\n{}",
        markdown::block(summary, places),
        markdown::layout(&fields, 0, places)
    )
}

/// A table of offsets: where each field begins, its size, the constant that places it, and
/// what it is.
fn offsets<const N: usize>(rows: [[String; 4]; N]) -> String {
    markdown::table(["Offset", "Size", "Constant", "What it is"], rows)
}

/// The row of the field the range constant `name` places.
fn ranged(name: &str, places: Places<'_>) -> [String; 4] {
    let (start, end) = SOURCE.range(name);
    offset(start, end - start, name, places)
}

/// The row of a field at `start`, `size` bytes long, that the constant `name` places.
fn offset(start: u64, size: u64, name: &str, places: Places<'_>) -> [String; 4] {
    [
        start.to_string(),
        size.to_string(),
        format!("`{name}`"),
        markdown::cell(SOURCE.doc(name), places),
    ]
}

/// A doc without its sections, such as `# Errors`: the description alone.
fn before_sections(doc: &str) -> &str {
    doc.split_once("\n# ")
        .map_or(doc, |(description, _)| description)
}
