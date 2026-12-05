//! Error type. Every failure is a value: a model that cannot compute stops the run.

use ballast_math::MathError;

/// A backtest could not run.
#[derive(Debug, thiserror::Error)]
pub enum Error {
    /// An intermediate or final value does not fit its type.
    #[error("arithmetic overflow")]
    Overflow,
    /// The decision rule or one of its types refused a value.
    #[error("decision rule: {0}")]
    Rule(MathError),
    /// The strategy cannot be opened as asked.
    #[error("cannot open the strategy: {0}")]
    Opening(&'static str),
    /// A model was asked to do what the venue would refuse.
    #[error("venue model: {0}")]
    Venue(&'static str),
    /// Price data is missing, malformed or does not match its manifest.
    #[error("price data: {0}")]
    Data(String),
    /// Rate data (Kamino's interest and prices, Binance's funding) is missing, malformed
    /// or does not match its manifest.
    #[error("rate data: {0}")]
    Rates(String),
    /// A worker thread of a study panicked.
    #[error("a study thread panicked")]
    Panic,
    /// Reading price or rate data failed.
    #[error("reading {path}: {source}")]
    Io {
        /// The file or directory.
        path: String,
        /// What failed.
        source: std::io::Error,
    },
}

impl From<MathError> for Error {
    fn from(error: MathError) -> Self {
        match error {
            MathError::Overflow => Self::Overflow,
            other => Self::Rule(other),
        }
    }
}
