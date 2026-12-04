//! The shape of the vector files, and values as the TypeScript API writes them.

use ballast_program::state::SettingsData;
use serde_json::{Value, json};
use solana_address::Address;

/// What every vector file says about itself, after what it holds.
pub(crate) fn about(what: &str) -> String {
    format!("{what}, written by programs/ballast/tests/golden. Do not edit: run `make vectors`.")
}

/// A vector file: `about`, then `fields`, then sections of vectors, one vector per line so a
/// diff shows which changed.
pub(crate) fn file(
    about: &str,
    fields: &[(&str, Value)],
    sections: &[(&str, Vec<Value>)],
) -> String {
    let mut parts = vec![format!("  \"about\": {}", Value::from(about))];
    parts.extend(
        fields
            .iter()
            .map(|(name, value)| format!("  \"{name}\": {value}")),
    );
    parts.extend(sections.iter().map(|(name, vectors)| {
        let lines: Vec<String> = vectors
            .iter()
            .map(|vector| format!("    {vector}"))
            .collect();
        format!("  \"{name}\": [\n{}\n  ]", lines.join(",\n"))
    }));
    let text = format!("{{\n{}\n}}\n", parts.join(",\n"));
    serde_json::from_str::<Value>(&text).unwrap();
    text
}

/// A name of the program, `snake_case`, as the TypeScript API writes it: `camelCase`.
pub(crate) fn camel(name: &str) -> String {
    let mut words = name.split('_');
    let first = words.next().unwrap_or_default().to_owned();
    words.fold(first, |mut text, word| {
        let mut chars = word.chars();
        if let Some(c) = chars.next() {
            text.extend(c.to_uppercase());
            text.push_str(chars.as_str());
        }
        text
    })
}

/// A public key, in base58.
pub(crate) fn key(bytes: &[u8; 32]) -> String {
    Address::new_from_array(*bytes).to_string()
}

/// Bytes in hex.
pub(crate) fn hex(bytes: &[u8]) -> String {
    use std::fmt::Write;

    bytes.iter().fold(String::new(), |mut text, byte| {
        write!(text, "{byte:02x}").unwrap();
        text
    })
}

/// Settings as the account stores them, in the shape of `@ballast/math`'s `Settings`.
pub(crate) fn settings(settings: &SettingsData) -> Value {
    json!({
        "mode": match settings.mode {
            0 => json!("off"),
            1 => json!("warnOnly"),
            2 => json!("protect"),
            other => json!(other),
        },
        "trading": {
            "min": settings.trading_min.get(),
            "target": settings.trading_target.get(),
            "max": settings.trading_max.get(),
        },
        "lending": {
            "target": settings.lending_target.get(),
            "trigger": settings.lending_trigger.get(),
            "borrowCapLtv": settings.borrow_cap_ltv.get(),
        },
        "returnThreshold": settings.return_threshold.get().to_string(),
        "maxSlippage": settings.max_slippage.get(),
        "deleverageOrder": match settings.deleverage_order {
            0 => json!("tradingFirst"),
            1 => json!("lendingFirst"),
            other => json!(other),
        },
    })
}

/// The settings of the fixtures: the backtested trading band of 600 / 900 / 1500%.
pub(crate) fn backtested() -> SettingsData {
    SettingsData {
        mode: 2,
        deleverage_order: 0,
        trading_min: 60_000.into(),
        trading_target: 90_000.into(),
        trading_max: 150_000.into(),
        lending_target: 6_000.into(),
        lending_trigger: 7_500.into(),
        borrow_cap_ltv: 5_000.into(),
        max_slippage: 50.into(),
        return_threshold: 50_000_000.into(),
    }
}

/// Settings with every field at its largest: bytes an encoder writes, which the program
/// refuses.
pub(crate) fn largest() -> SettingsData {
    SettingsData {
        mode: 2,
        deleverage_order: 1,
        trading_min: u32::MAX.into(),
        trading_target: u32::MAX.into(),
        trading_max: u32::MAX.into(),
        lending_target: u32::MAX.into(),
        lending_trigger: u32::MAX.into(),
        borrow_cap_ltv: u32::MAX.into(),
        max_slippage: u32::MAX.into(),
        return_threshold: i64::MAX.into(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn names_are_camel_case() {
        assert_eq!(camel("create_account"), "createAccount");
        assert_eq!(camel("event_authority"), "eventAuthority");
        assert_eq!(camel("owner"), "owner");
    }
}
