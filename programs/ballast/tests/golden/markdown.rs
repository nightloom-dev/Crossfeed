//! Doc comments as Markdown, and the parts every reference shares.

use std::fmt::Write;

use crate::source::{Field, SOURCE};

/// Where the references describe a name a doc links to, if they do: a link target relative to
/// `docs/reference/`, such as `events.md#settingschanged`.
pub(crate) type Places<'a> = &'a dyn Fn(&str) -> Option<String>;

/// No name is described anywhere: every link becomes a code span.
pub(crate) fn nowhere(_: &str) -> Option<String> {
    None
}

/// The first lines of a reference: its title and where it comes from.
pub(crate) fn title(title: &str) -> String {
    format!(
        "# {title}\n\n_Generated from the program's source by `programs/ballast/tests/golden`. \
         Do not edit: run `make vectors`._\n"
    )
}

/// The paragraphs of a doc.
pub(crate) fn paragraphs(doc: &str) -> impl Iterator<Item = &str> {
    doc.split("\n\n")
        .map(str::trim)
        .filter(|paragraph| !paragraph.is_empty())
}

/// A doc as Markdown: each intra-doc link becomes a code span, linked where `places` says the
/// name is described, and `<` outside code becomes `&lt;`, so no text reads as HTML.
pub(crate) fn block(doc: &str, places: Places<'_>) -> String {
    let mut fenced = false;
    let lines: Vec<String> = doc
        .lines()
        .map(|line| {
            if line.trim_start().starts_with("```") {
                fenced = !fenced;
                return line.to_owned();
            }
            if fenced {
                line.to_owned()
            } else {
                escape(&links(line, places))
            }
        })
        .collect();
    lines.join("\n")
}

/// A doc whose sections, such as `# Errors`, open with their name as a paragraph: a reference's
/// headings are its own.
pub(crate) fn with_sections(doc: &str) -> String {
    let mut fenced = false;
    let lines: Vec<String> = doc
        .lines()
        .map(|line| {
            if line.trim_start().starts_with("```") {
                fenced = !fenced;
            }
            match line.strip_prefix("# ") {
                Some(name) if !fenced => format!("{name}:\n"),
                _ => line.to_owned(),
            }
        })
        .collect();
    lines.join("\n")
}

/// A doc on one line, for a table's cell.
pub(crate) fn cell(doc: &str, places: Places<'_>) -> String {
    let text = block(doc, places);
    let words: Vec<&str> = text.split_whitespace().collect();
    words.join(" ").replace('|', "\\|")
}

/// A table: a row of headers, then one row each.
pub(crate) fn table<const N: usize>(
    headers: [&str; N],
    rows: impl IntoIterator<Item = [String; N]>,
) -> String {
    let mut text = format!("| {} |\n|{}\n", headers.join(" | "), " --- |".repeat(N));
    for row in rows {
        writeln!(text, "| {} |", row.join(" | ")).unwrap();
    }
    text
}

/// The bytes of a layout: where each field begins, `base` added, its size, its name, its type
/// and what it is.
pub(crate) fn layout(fields: &[Field], base: usize, places: Places<'_>) -> String {
    table(
        ["Offset", "Size", "Field", "Type", "What it is"],
        fields.iter().map(|field| {
            [
                (base + field.offset).to_string(),
                field.size.to_string(),
                format!("`{}`", field.path),
                field.ty.to_string(),
                cell(&field.doc, places),
            ]
        }),
    )
}

/// The section of an enumeration: its doc and its values.
pub(crate) fn enumeration(name: &str, places: Places<'_>) -> String {
    format!(
        "\n### `{name}`\n\n{}\n\n{}",
        block(SOURCE.doc(name), places),
        table(
            ["Value", "Name", "What it means"],
            SOURCE.variants(name).iter().map(|variant| {
                [
                    variant.value.to_string(),
                    format!("`{}`", variant.name),
                    cell(&variant.doc, places),
                ]
            })
        )
    )
}

/// A section of constants: each one's name, its value as the reference shows it, and its doc.
pub(crate) fn constants<const N: usize>(
    heading: &str,
    constants: [(&str, String); N],
    places: Places<'_>,
) -> String {
    format!(
        "\n{heading} Constants\n\n{}",
        table(
            ["Name", "Value", "What it is"],
            constants.map(|(name, value)| [
                format!("`{name}`"),
                value,
                cell(SOURCE.doc(name), places),
            ])
        )
    )
}

/// Bytes as hex pairs, the way a reader compares them with a dump: `e4 45 a5`.
pub(crate) fn bytes(bytes: &[u8]) -> String {
    let pairs: Vec<String> = bytes.iter().map(|byte| format!("{byte:02x}")).collect();
    format!("`{}`", pairs.join(" "))
}

/// A name with its first letter capitalized, for a heading.
pub(crate) fn capitalized(name: &str) -> String {
    let mut chars = name.chars();
    chars.next().map_or_else(String::new, |first| {
        first.to_uppercase().chain(chars).collect()
    })
}

/// `line` with its intra-doc links, "[`path`]" or "[`text`](path)", made code spans or links.
fn links(line: &str, places: Places<'_>) -> String {
    let mut text = String::new();
    let mut rest = line;
    while let Some(start) = rest.find("[`") {
        let (before, from) = rest.split_at(start);
        text.push_str(before);
        let Some(end) = from.find("`]") else {
            rest = from;
            break;
        };
        let written = &from[2..end];
        let after = &from[end + 2..];
        let target = after
            .strip_prefix('(')
            .and_then(|target| target.split_once(')'))
            .filter(|(path, _)| is_path(path));
        let (name, path, after) = match target {
            // The text as written, linked by the path.
            Some((path, after)) => (written.to_owned(), path, after),
            None if after.starts_with(['(', '[']) => {
                // A link with a target of its own, kept as written.
                text.push_str(&from[..end + 2]);
                rest = after;
                continue;
            }
            None => (short(written), written, after),
        };
        match places(&short(path)) {
            Some(target) => write!(text, "[`{name}`]({target})").unwrap(),
            None => write!(text, "`{name}`").unwrap(),
        }
        rest = after;
    }
    text.push_str(rest);
    text
}

/// Whether a link's target is a Rust path, such as `Self::ALL`, rather than a page.
fn is_path(target: &str) -> bool {
    !target.is_empty()
        && target
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '_' || c == ':')
}

/// A Rust path as a reader of the references knows it: from its first type on, without the
/// modules before it, or its last segment if it names no type. `Self::` is dropped.
fn short(path: &str) -> String {
    let segments: Vec<&str> = path
        .split("::")
        .filter(|segment| *segment != "Self")
        .collect();
    let first_type = segments
        .iter()
        .position(|segment| segment.starts_with(|c: char| c.is_ascii_uppercase()));
    match first_type {
        Some(at) => segments[at..].join("::"),
        None => segments.last().copied().unwrap_or(path).to_owned(),
    }
}

/// `line` with each `<` outside a code span written as `&lt;`.
fn escape(line: &str) -> String {
    let mut code = false;
    let mut text = String::with_capacity(line.len());
    for c in line.chars() {
        if c == '`' {
            code = !code;
        }
        if c == '<' && !code {
            text.push_str("&lt;");
        } else {
            text.push(c);
        }
    }
    text
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn links_become_code_spans_or_links() {
        let places = |name: &str| (name == "apply_settings").then(|| "#apply_settings".to_owned());
        assert_eq!(
            block(
                "see [`super::apply_settings`], [`crate::state::SEED`] and [`Event::VERSION`]",
                &places
            ),
            "see [`apply_settings`](#apply_settings), `SEED` and `Event::VERSION`"
        );
        assert_eq!(
            block("[`AccountSpec`]s and [`Self::NAME`]", &nowhere),
            "`AccountSpec`s and `NAME`"
        );
        assert_eq!(
            block("[`kept`](https://example.com)", &nowhere),
            "[`kept`](https://example.com)"
        );
        assert_eq!(
            block(
                "[`ALL`](Self::ALL) and [`set`](super::apply_settings)",
                &places
            ),
            "`ALL` and [`set`](#apply_settings)"
        );
    }

    #[test]
    fn angle_brackets_outside_code_are_escaped() {
        assert_eq!(
            block("sha256(\"event:<Name>\") and `a < b`", &nowhere),
            "sha256(\"event:&lt;Name>\") and `a < b`"
        );
        assert_eq!(
            block("```text\n<kept>\n```", &nowhere),
            "```text\n<kept>\n```"
        );
    }

    #[test]
    fn sections_open_with_their_name() {
        assert_eq!(
            with_sections("Does.\n\n# Errors\n- one;\n- two.\n```\n# kept\n```"),
            "Does.\n\nErrors:\n\n- one;\n- two.\n```\n# kept\n```"
        );
    }

    #[test]
    fn a_cell_is_one_line_with_its_bars_escaped() {
        assert_eq!(
            cell("first line\nsecond `a | b`", &nowhere),
            "first line second `a \\| b`"
        );
    }
}
