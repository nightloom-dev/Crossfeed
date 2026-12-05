//! Command-line flags, given as `--name value`.

use std::collections::BTreeMap;
use std::path::PathBuf;

/// Flags given as `--name value`, each at most once.
pub(crate) struct Flags(BTreeMap<String, String>);

impl Flags {
    /// Parses `args`, accepting only the flag names in `known`.
    pub(crate) fn parse(args: &[String], known: &[&str]) -> Result<Self, String> {
        let mut flags = BTreeMap::new();
        let mut it = args.iter();
        while let Some(arg) = it.next() {
            let name = arg
                .strip_prefix("--")
                .filter(|name| known.contains(name))
                .ok_or_else(|| format!("unknown argument {arg}"))?;
            let value = it.next().ok_or_else(|| format!("{arg} needs a value"))?;
            if flags.insert(name.to_owned(), value.clone()).is_some() {
                return Err(format!("{arg} is given twice"));
            }
        }
        Ok(Self(flags))
    }

    /// The value of `--name`, if given.
    pub(crate) fn text(&self, name: &str) -> Option<&str> {
        self.0.get(name).map(String::as_str)
    }

    /// The value of `--name`, which must be given.
    pub(crate) fn required(&self, name: &str) -> Result<&str, String> {
        self.text(name)
            .ok_or_else(|| format!("--{name} is required"))
    }

    /// The value of `--name` as a positive whole number, or `default`.
    pub(crate) fn number(&self, name: &str, default: u32) -> Result<u32, String> {
        let Some(text) = self.text(name) else {
            return Ok(default);
        };
        match text.parse::<u32>() {
            Ok(n) if n > 0 => Ok(n),
            _ => Err(format!(
                "--{name} needs a positive whole number, not {text}"
            )),
        }
    }

    /// The directory of the fetched prices: `--data`, or this crate's `data/`.
    pub(crate) fn data(&self) -> PathBuf {
        self.directory("data", "data")
    }

    /// The directory of the older prices: `--history`, or this crate's
    /// `data-history/`.
    pub(crate) fn history(&self) -> PathBuf {
        self.directory("history", "data-history")
    }

    /// The directory of the fetched rates: `--rates`, or this crate's `data-rates/`.
    pub(crate) fn rates(&self) -> PathBuf {
        self.directory("rates", "data-rates")
    }

    /// The directory `--name`, or `default` in this crate.
    fn directory(&self, name: &str, default: &str) -> PathBuf {
        self.text(name).map_or_else(
            || PathBuf::from(env!("CARGO_MANIFEST_DIR")).join(default),
            PathBuf::from,
        )
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn args(list: &[&str]) -> Vec<String> {
        list.iter().map(|s| (*s).to_owned()).collect()
    }

    #[test]
    fn flags_take_one_value_each() {
        let flags =
            Flags::parse(&args(&["--days", "90", "--out", "r.md"]), &["days", "out"]).unwrap();
        assert_eq!(flags.number("days", 30), Ok(90));
        assert_eq!(flags.number("step", 7), Ok(7));
        assert_eq!(flags.text("out"), Some("r.md"));
        assert!(flags.required("step").is_err());
    }

    #[test]
    fn mistakes_are_explained() {
        let known = ["days"];
        let error = |list: &[&str]| Flags::parse(&args(list), &known).err().unwrap();
        assert_eq!(error(&["--weeks", "2"]), "unknown argument --weeks");
        assert_eq!(error(&["days", "2"]), "unknown argument days");
        assert_eq!(error(&["--days"]), "--days needs a value");
        assert_eq!(
            error(&["--days", "1", "--days", "2"]),
            "--days is given twice"
        );
        let zero = Flags::parse(&args(&["--days", "0"]), &known).unwrap();
        assert_eq!(
            zero.number("days", 30),
            Err("--days needs a positive whole number, not 0".to_owned())
        );
    }
}
