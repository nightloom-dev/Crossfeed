//! Errors of the Phoenix adapter, in Phoenix's area of the program's codes (ADR 0006).
//!
//! Codes are [`crate::error::CODE_BASE`] plus `0x05xx`, under the program's rules
//! (`crate::error`): a code is never reused or renumbered, and a new variant takes the next
//! code. Failures
//! that are not Phoenix's own (an account count, a missing signature, an account passed
//! read-only) are [`crate::error::BallastError`]s. An error of Phoenix, Ember or Hawkeye
//! that fails a CPI keeps that program's own code.

use pinocchio::program_error::ProgramError;

/// Why a Phoenix operation failed.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[repr(u32)]
pub enum PhoenixError {
    // Accounts.
    /// A program account is not the program the call goes to: Phoenix Eternal, Hawkeye,
    /// Ember, SPL Token or the System program.
    WrongProgram = 0xBA11_0500,
    /// An account of the exchange is not Phoenix's: its global configuration, log authority,
    /// perp asset map, trader index, active trader buffer, global vault, withdraw queue,
    /// Ember's state or vault, or a mint. Also a perp asset map a reduction reads that does
    /// not read as Phoenix's: another owner than Eternal, another size or discriminant.
    WrongExchangeAccount = 0xBA11_0501,
    /// The trader account is not the one pinned in the venue's configuration.
    WrongTraderAccount = 0xBA11_0502,
    /// The account is not a Phoenix trader account whose authority is the Ballast account.
    NotTheTrader = 0xBA11_0503,
    /// The order book and splines are not a market pinned in the venue's configuration; for
    /// an instruction that takes every pinned market, not the market pinned at their place, or
    /// not this program's address where none is.
    UnknownMarket = 0xBA11_0504,
    /// A token account is not an initialized SPL Token account of the Ballast account for
    /// the mint the call takes.
    WrongTokenAccount = 0xBA11_0505,

    // Configuration.
    /// The markets of a configuration are invalid: none, more than fit, an address of zero,
    /// or one market or asset twice.
    InvalidMarkets = 0xBA11_0506,

    // Hawkeye's views.
    /// Hawkeye left no return data, or another program set the return data.
    MissingReturnData = 0xBA11_0507,
    /// The return data is not the view asked for: another length or magic.
    UnexpectedReturnData = 0xBA11_0508,
    /// The view has a version this program does not read.
    UnsupportedReturnVersion = 0xBA11_0509,
    /// A view of one asset describes another asset than the one asked for.
    WrongAsset = 0xBA11_050A,
    /// A value of a view does not fit the program's money type.
    ValueOutOfRange = 0xBA11_050B,

    // Operations.
    /// An amount, size or price of zero, which Phoenix and Ember refuse.
    ZeroAmount = 0xBA11_050C,
    /// A withdrawal moved the token balance by something else than nothing (queued) or at
    /// most the amount asked (paid).
    UnexpectedWithdrawal = 0xBA11_050D,

    // Health.
    /// The trader account has a position or resting orders in a market the configuration
    /// does not pin, so its health would leave them out.
    UnpinnedPosition = 0xBA11_050E,

    // Opening.
    /// The trader account has room for fewer positions than the markets the opening pins.
    TooFewPositions = 0xBA11_050F,
    /// An account given as a market's order book is not a Phoenix order book, or its splines
    /// are not Phoenix's address of the order book's splines.
    NotAMarket = 0xBA11_0510,

    // The withdraw queue.
    /// The withdraw queue does not read as Phoenix's: another size or discriminant, more
    /// requests than it holds, or a link to no node.
    UnreadableWithdrawQueue = 0xBA11_0511,
    /// A withdrawal Phoenix did not pay is not in its queue as the trader's one request for
    /// the amount asked.
    WithdrawalNotQueued = 0xBA11_0512,

    // Reductions.
    /// A market a reduction trades has no index price: no entry in Phoenix's perp asset map,
    /// or fewer of its oracles' prices count than Phoenix's quorum, a price counting if it is
    /// not zero, its oracle is not scored divergent, and it is at most
    /// [`super::reduce::INDEX_PRICE_MAX_AGE_SLOTS`] old and within Phoenix's own stale
    /// threshold. The order's limit would rest on prices Phoenix's oracles no longer vouch for.
    IndexPriceUnavailable = 0xBA11_0513,
}

impl PhoenixError {
    /// Every error, in code order. The tests check codes against this list.
    pub const ALL: &[Self] = &[
        Self::WrongProgram,
        Self::WrongExchangeAccount,
        Self::WrongTraderAccount,
        Self::NotTheTrader,
        Self::UnknownMarket,
        Self::WrongTokenAccount,
        Self::InvalidMarkets,
        Self::MissingReturnData,
        Self::UnexpectedReturnData,
        Self::UnsupportedReturnVersion,
        Self::WrongAsset,
        Self::ValueOutOfRange,
        Self::ZeroAmount,
        Self::UnexpectedWithdrawal,
        Self::UnpinnedPosition,
        Self::TooFewPositions,
        Self::NotAMarket,
        Self::UnreadableWithdrawQueue,
        Self::WithdrawalNotQueued,
        Self::IndexPriceUnavailable,
    ];

    /// The code the program returns for this error.
    #[must_use]
    pub const fn code(self) -> u32 {
        self as u32
    }
}

impl From<PhoenixError> for ProgramError {
    fn from(error: PhoenixError) -> Self {
        Self::Custom(error.code())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::error::{CODE_BASE, area};

    /// Phoenix's block of codes (ADR 0006).
    const AREA: u32 = 0x0500;

    #[test]
    fn every_code_is_unique_and_in_code_order() {
        let codes: Vec<u32> = PhoenixError::ALL.iter().map(|error| error.code()).collect();
        assert!(codes.windows(2).all(|pair| pair[0] < pair[1]), "{codes:x?}");
    }

    #[test]
    fn every_code_carries_the_base() {
        for error in PhoenixError::ALL {
            assert_eq!(error.code() & 0xFFFF_0000, CODE_BASE, "{error:?}");
            assert_ne!(error.code(), CODE_BASE, "{error:?}");
        }
    }

    #[test]
    fn every_code_is_in_phoenixs_area() {
        for error in PhoenixError::ALL {
            assert_eq!(error.code() & 0xFFFF_FF00, CODE_BASE | AREA, "{error:?}");
            assert_eq!(
                area(error.code()).map(|area| area.name),
                Some("phoenix"),
                "{error:?}"
            );
        }
    }

    #[test]
    fn codes_never_change() {
        // A changed line here breaks every client that knows the old code: add, never edit.
        let expected = [
            (PhoenixError::WrongProgram, 0xBA11_0500),
            (PhoenixError::WrongExchangeAccount, 0xBA11_0501),
            (PhoenixError::WrongTraderAccount, 0xBA11_0502),
            (PhoenixError::NotTheTrader, 0xBA11_0503),
            (PhoenixError::UnknownMarket, 0xBA11_0504),
            (PhoenixError::WrongTokenAccount, 0xBA11_0505),
            (PhoenixError::InvalidMarkets, 0xBA11_0506),
            (PhoenixError::MissingReturnData, 0xBA11_0507),
            (PhoenixError::UnexpectedReturnData, 0xBA11_0508),
            (PhoenixError::UnsupportedReturnVersion, 0xBA11_0509),
            (PhoenixError::WrongAsset, 0xBA11_050A),
            (PhoenixError::ValueOutOfRange, 0xBA11_050B),
            (PhoenixError::ZeroAmount, 0xBA11_050C),
            (PhoenixError::UnexpectedWithdrawal, 0xBA11_050D),
            (PhoenixError::UnpinnedPosition, 0xBA11_050E),
            (PhoenixError::TooFewPositions, 0xBA11_050F),
            (PhoenixError::NotAMarket, 0xBA11_0510),
            (PhoenixError::UnreadableWithdrawQueue, 0xBA11_0511),
            (PhoenixError::WithdrawalNotQueued, 0xBA11_0512),
            (PhoenixError::IndexPriceUnavailable, 0xBA11_0513),
        ];
        assert_eq!(
            expected.map(|(error, _)| error).as_slice(),
            PhoenixError::ALL
        );
        for (error, code) in expected {
            assert_eq!(
                ProgramError::from(error),
                ProgramError::Custom(code),
                "{error:?}"
            );
        }
    }
}
