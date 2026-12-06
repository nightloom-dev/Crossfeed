//! `docs/reference/venues.md`: the venues' data the program reads in place rather than through
//! an instruction's accounts, for clients that read the same bytes: Phoenix's withdraw queue,
//! its perp asset map and Hawkeye's views, Kamino's obligation and reserve as the autopilot's
//! decision reads them, and the order of that read.
//!
//! Phoenix's offsets are the program's: the queue's and the map's are the ranges its readers
//! take, the return data's the layouts it decodes them with. Kamino's are klend's ([`kamino`]).
//! The program's
//! unit tests check them against the venues' crates; here each value the page shows is checked
//! against the compiled program, where the program has it as a value.

mod kamino;

use std::fmt::Write;

use ballast_program::instruction::AccountSpec;
use ballast_program::venues::phoenix::accounts::Views;
use ballast_program::venues::phoenix::address::{ETERNAL, HAWKEYE, PERP_ASSET_MAP, WITHDRAW_QUEUE};
use ballast_program::venues::phoenix::asset_map::{
    ASSET_ID_LOWER, ASSET_ID_UPPER, ASSET_MAP_CAPACITY, ASSET_MAP_DISCRIMINANT, ASSET_MAP_LEN,
    DIVERGENCE_SCORES_AT, ENTRIES_AT, ENTRIES_USED, ENTRY_LEN, MAX_ORACLES, ORACLE_DATA_LEN,
    ORACLE_PRICE_LEN, ORACLE_PRICES_AT, ORDERBOOK, PERP, QUORUM_AT, STALE_THRESHOLD, TOMBSTONE_AT,
    VARIANT_AT,
};
use ballast_program::venues::phoenix::cpi::view_asset_data;
use ballast_program::venues::phoenix::margin::{
    ASSET_MAGIC, ASSET_RETURN_LEN, MARGIN_MAGIC, MARGIN_RETURN_LEN, RETURN_VERSION,
};
use ballast_program::venues::phoenix::queue::{QUEUE_CAPACITY, QUEUE_DISCRIMINANT, QUEUE_LEN};
use ballast_program::venues::phoenix::reduce::INDEX_PRICE_MAX_AGE_SLOTS;
use phoenix_rise_ix::HawkeyeInstruction;

use crate::json::key;
use crate::markdown::{self, Places};
use crate::source::SOURCE;

/// The page's first paragraphs, before its sections.
const LEAD: &str = "Phoenix's data the program reads at offsets of its own: the withdraw \
                    queue, where it finds the trader's waiting withdrawal; the perp asset map, \
                    where it finds a market's oracle prices; and the return data of Hawkeye's \
                    views, which give it the trader's margin. A client that reads the same \
                    bytes at the same offsets sees what the program sees. The program's tests \
                    check each offset against Phoenix's own crates, `phoenix-rise-accounts` and \
                    `phoenix-rise-ix` 0.15.0.\n\nKamino's obligation and its debt reserve are \
                    read in place too, for the autopilot's decision, in klend's own layout as \
                    `klend-interface` publishes it. The last section gives the order a decision \
                    reads both venues in, and the vectors of that read.";

/// The file of the withdraw queue's reader, from `src/`.
const QUEUE: &str = "venues/phoenix/queue.rs";
/// The file of the perp asset map's reader.
const ASSET_MAP: &str = "venues/phoenix/asset_map.rs";
/// The file of the views' decoder.
const MARGIN: &str = "venues/phoenix/margin.rs";
/// The file of a reduction's orders.
const REDUCE: &str = "venues/phoenix/reduce.rs";

/// `docs/reference/venues.md`.
pub(crate) fn reference() -> String {
    let places = |name: &str| crate::place(name, "venues.md");
    let mut text = markdown::title("Venues");
    writeln!(text, "\n{LEAD}").unwrap();
    text.push_str(&queue(&places));
    text.push_str(&asset_map(&places));
    text.push_str(&views(&places));
    text.push_str(&kamino::section(&places));
    text.push_str(&decision(&places));
    text
}

/// The section of a decision's read: the order the program reads both venues in, and the
/// vectors of that read.
fn decision(places: Places<'_>) -> String {
    let trading = "venues/trading.rs";
    let queued = |field| markdown::cell(SOURCE.field_doc("QueuedWithdrawals", field), places);
    format!(
        "\n## A decision's read\n\nEvery remedy takes the same decision before it acts (ADR \
         0009), and a client repeats it to know which remedy the rule calls for, and with what \
         amount or fraction. Once the remedy's accounts and the composition guard are checked, \
         and the mode in force is `Protect`, the program reads:\n\
         1. the lending venue: an obligation klend has closed reads as no position, with \
         nothing refreshed; otherwise both reserves and the obligation are refreshed in the \
         slot, and [`decision_health`](#decision_health) reads the obligation and its debt \
         reserve under the lending band in force, and the lending market's flags;\n\
         2. Phoenix's withdraw queue, for the trader's active requests ([the \
         queue](#phoenixs-withdraw-queue));\n\
         3. Hawkeye's [`ViewMargin`](#viewmargin), then, if it counts a position, \
         [`ViewMarginForAsset`](#viewmarginforasset) of each pinned market, in the \
         configuration's order: [the trading health](#the-trading-health), with the queued \
         requests and the enqueueing fee of each counted as paid;\n\
         4. the rule, `decide()` of `@ballast/math`, on both venues' health with the settings \
         in force.\n\n\
         `programs/ballast/vectors/decisions.json` holds cases of this read, each run through \
         the program's own code on the host, with Hawkeye's return data in place of its calls: \
         a client that reads as the program reads matches every one. Beside the Ballast \
         account and its Phoenix trader account, the same in every case, a case gives:\n\
         - `case`: what it shows, with its numbers;\n\
         - `now`: the slot and the Unix time the program reads in;\n\
         - `settings`: the settings in force, as the other vectors give them;\n\
         - `markets`: the asset ids of the markets the configuration pins, in its order;\n\
         - `lendingMarket`: the lending market's data;\n\
         - `obligation` and `debtReserve`: their data as klend's refresh leaves it in the \
         slot, `null` for an obligation klend has closed;\n\
         - `queue`: Phoenix's withdraw queue;\n\
         - `views`: Hawkeye's return data, in the order the program reads it.\n\n\
         Off-chain, the data comes from a simulation: of klend's refresh instructions, which \
         returns the accounts as the refresh leaves them, and of Hawkeye's views, which \
         returns their data. Account data is its length and its runs of 8-byte words that are \
         not all zero, each an offset and the run's bytes in hex: every other byte is zero. \
         Integers of 64 bits are decimal strings.\n\n\
         Then either what the program reads:\n\
         - `health`: {}\n\
         - `positions`: {}\n\
         - `queued`: {}\n  \
         - `requests`: {}\n  \
         - `amount`: {}\n\
         - `action`: The rule's action, as `@ballast/math`'s vectors give it.\n\n\
         Or `error`: the name of the [error](errors.md) the program returns.\n",
        markdown::cell(SOURCE.doc("DecisionHealth"), places),
        markdown::cell(SOURCE.doc_in(trading, "Positions"), places),
        markdown::cell(SOURCE.doc("QueuedWithdrawals"), places),
        queued("requests"),
        queued("amount"),
    )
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

/// The section of Phoenix's perp asset map: its constants, the offsets the reader takes in the
/// account and in an entry, and the limits of a reduction the program makes of a market's
/// oracle prices.
fn asset_map(places: Places<'_>) -> String {
    let as_range = |range: core::ops::Range<usize>| (range.start as u64, range.end as u64);
    for (name, range) in [
        ("ENTRIES_USED", ENTRIES_USED),
        ("STALE_THRESHOLD", STALE_THRESHOLD),
        ("ORDERBOOK", ORDERBOOK),
        ("ASSET_ID_LOWER", ASSET_ID_LOWER),
        ("ASSET_ID_UPPER", ASSET_ID_UPPER),
    ] {
        assert_eq!(SOURCE.range(name), as_range(range), "{name}");
    }
    let mut text = format!(
        "\n## Phoenix's perp asset map\n\n{}\n\nThe map is the account `{}`, owned by \
         Eternal, `{}`, and {ASSET_MAP_LEN} bytes long. Its integers are little-endian and \
         unsigned.\n",
        markdown::block(SOURCE.module(ASSET_MAP), places),
        key(&PERP_ASSET_MAP),
        key(&ETERNAL),
    );
    text.push_str(&markdown::constants(
        "###",
        [
            (
                "ASSET_MAP_DISCRIMINANT",
                markdown::bytes(&ASSET_MAP_DISCRIMINANT),
            ),
            ("ASSET_MAP_CAPACITY", ASSET_MAP_CAPACITY.to_string()),
            ("ENTRY_LEN", ENTRY_LEN.to_string()),
            ("ASSET_MAP_LEN", ASSET_MAP_LEN.to_string()),
            ("MAX_ORACLES", MAX_ORACLES.to_string()),
            ("ORACLE_PRICE_LEN", ORACLE_PRICE_LEN.to_string()),
            ("ORACLE_DATA_LEN", ORACLE_DATA_LEN.to_string()),
            ("PERP", PERP.to_string()),
            (
                "INDEX_PRICE_MAX_AGE_SLOTS",
                INDEX_PRICE_MAX_AGE_SLOTS.to_string(),
            ),
        ],
        places,
    ));
    let at = |offset: usize| offset as u64;
    let account = [
        offset(
            0,
            ASSET_MAP_DISCRIMINANT.len() as u64,
            "ASSET_MAP_DISCRIMINANT",
            places,
        ),
        ranged("ENTRIES_USED", places),
        offset(
            at(ENTRIES_AT),
            at(ENTRY_LEN) * u64::from(ASSET_MAP_CAPACITY),
            "ENTRIES_AT",
            places,
        ),
    ];
    let entry = [
        offset(
            at(ORACLE_PRICES_AT),
            at(ORACLE_PRICE_LEN * MAX_ORACLES),
            "ORACLE_PRICES_AT",
            places,
        ),
        ranged("STALE_THRESHOLD", places),
        offset(at(DIVERGENCE_SCORES_AT), 1, "DIVERGENCE_SCORES_AT", places),
        offset(at(QUORUM_AT), 1, "QUORUM_AT", places),
        ranged("ORDERBOOK", places),
        ranged("ASSET_ID_LOWER", places),
        ranged("ASSET_ID_UPPER", places),
        offset(at(TOMBSTONE_AT), 1, "TOMBSTONE_AT", places),
        offset(at(VARIANT_AT), 1, "VARIANT_AT", places),
    ];
    assert_eq!(
        SOURCE.constant("INDEX_PRICE_MAX_AGE_SLOTS"),
        INDEX_PRICE_MAX_AGE_SLOTS
    );
    write!(
        text,
        "\n### Offsets in the account\n\n{}\n### Offsets in an entry\n\nFrom the entry's \
         first byte.\n\n{}\n### A reduction's limits\n\n{}\n\n{}\n",
        offsets(account),
        offsets(entry),
        markdown::block(SOURCE.module(REDUCE), places),
        markdown::block(
            before_sections(SOURCE.doc_in(REDUCE, "index_price")),
            places
        ),
    )
    .unwrap();
    text
}

/// A table of a view's accounts: their places, names, addresses and what they are.
fn accounts_table<'a>(
    accounts: impl IntoIterator<Item = &'a AccountSpec>,
    places: Places<'_>,
) -> String {
    markdown::table(
        ["#", "Account", "Address", "What it is"],
        accounts.into_iter().enumerate().map(|(index, spec)| {
            [
                index.to_string(),
                format!("`{}`", spec.name),
                spec.address
                    .map_or_else(String::new, |address| format!("`{}`", key(&address))),
                markdown::cell(spec.description, places),
            ]
        }),
    )
}

/// The section of Hawkeye's views: the accounts and data the program calls them with, the
/// constants of their return data, its layout for each view, and the health the program makes
/// of the trader's.
fn views(places: Places<'_>) -> String {
    assert_eq!(SOURCE.constant("RETURN_VERSION"), u64::from(RETURN_VERSION));
    let [hawkeye, accounts @ ..] = &Views::ACCOUNTS;
    assert_eq!(hawkeye.address, Some(HAWKEYE));
    let mut text = format!(
        "\n## Hawkeye's views\n\n{}\n\nHawkeye is `{}`. The program calls the views of the \
         trader, `ViewMargin` and `ViewMarginForAsset`, with these accounts, all read-only, and \
         reads the return data right after each call; return data another program set is \
         refused.\n\n{}\n{}",
        markdown::block(SOURCE.module(MARGIN), places),
        key(&HAWKEYE),
        accounts_table(accounts, places),
        data_table(),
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

/// The table of the data the program calls each view with, checked against the program's own
/// encoding where it has one.
fn data_table() -> String {
    let asset = view_asset_data(0x0403_0201);
    assert_eq!(
        asset[..8],
        HawkeyeInstruction::ViewMarginForAsset.discriminant()
    );
    assert_eq!(asset[8..], [1, 2, 3, 4, 0, 0, 0, 0]);
    let discriminant = |instruction: HawkeyeInstruction| {
        format!(
            "{}: the discriminant, 8 bytes",
            markdown::bytes(&instruction.discriminant())
        )
    };
    markdown::table(
        ["View", "Data"],
        [
            [
                "`ViewMargin`".to_owned(),
                discriminant(HawkeyeInstruction::ViewMargin),
            ],
            [
                "`ViewMarginForAsset`".to_owned(),
                format!(
                    "{}: the discriminant, then the asset id as a `u32`, then 4 zero bytes; 16 \
                     bytes",
                    markdown::bytes(&asset[..8]),
                ),
            ],
        ],
    )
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
