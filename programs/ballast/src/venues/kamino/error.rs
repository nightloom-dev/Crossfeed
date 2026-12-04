//! Errors of the Kamino adapter, each with a code that never changes.
//!
//! The adapter's area is 0x04xx of the program's codes (`crate::error`, ADR 0006). The rules
//! are the program's: a code is never reused or renumbered, and a new variant takes the next
//! code. A failure klend itself reports in a CPI keeps klend's code; these are the failures the
//! adapter finds before it calls klend or when it reads klend's accounts.

use pinocchio::program_error::ProgramError;

/// Why the Kamino adapter refused.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[repr(u32)]
pub enum KaminoError {
    // Accounts.
    /// A program account is not the program its place in the account list takes: klend,
    /// Kamino Farms, SPL Token, the System Program or a sysvar.
    WrongProgram = 0xBA11_0400,
    /// A lending market, reserve or obligation is not owned by klend.
    NotKlendAccount = 0xBA11_0401,
    /// An account owned by klend is not the account type its place takes: wrong
    /// discriminator, or too short.
    WrongKlendAccountType = 0xBA11_0402,
    /// The lending market is not the one the venue was opened in, or a reserve or obligation
    /// belongs to another market.
    WrongLendingMarket = 0xBA11_0403,
    /// The obligation is not the one the venue pinned, or it is owned by someone other than
    /// the Ballast account.
    WrongObligation = 0xBA11_0404,
    /// A reserve is not the one the venue pinned for its role.
    WrongReserve = 0xBA11_0405,
    /// A mint, vault or collateral account is not the one the reserve records.
    WrongReserveAccount = 0xBA11_0406,
    /// A farm account does not match the reserve's farm: the farm state is another, the
    /// obligation's farm account is not owned by Kamino Farms, or farm accounts are passed for
    /// a reserve without a farm (or the other way round).
    WrongFarm = 0xBA11_0407,
    /// A token account of the Ballast account is not an SPL Token account owned by its PDA
    /// and holding the reserve's mint.
    WrongTokenAccount = 0xBA11_0408,
    /// The reserve's token program is not SPL Token, the only one the adapter supports.
    UnsupportedTokenProgram = 0xBA11_0409,
    /// The obligation account was closed: klend closes an obligation when its last position
    /// is withdrawn. It must be opened again before it is used.
    ObligationClosed = 0xBA11_040A,

    // Obligation state.
    /// The obligation was not refreshed in the current slot, or an operation marked it stale
    /// after its refresh: its values may be out of date.
    ObligationStale = 0xBA11_040B,
    /// The obligation's prices did not pass a check the caller needs (klend's price status).
    PriceChecksMissing = 0xBA11_040C,
    /// The obligation holds more than one deposit or borrow, or a position in a reserve
    /// other than the pinned ones.
    UnexpectedPosition = 0xBA11_040D,
}

impl KaminoError {
    /// Every error, in code order. The tests check codes against this list.
    pub const ALL: &[Self] = &[
        Self::WrongProgram,
        Self::NotKlendAccount,
        Self::WrongKlendAccountType,
        Self::WrongLendingMarket,
        Self::WrongObligation,
        Self::WrongReserve,
        Self::WrongReserveAccount,
        Self::WrongFarm,
        Self::WrongTokenAccount,
        Self::UnsupportedTokenProgram,
        Self::ObligationClosed,
        Self::ObligationStale,
        Self::PriceChecksMissing,
        Self::UnexpectedPosition,
    ];

    /// The code the program returns for this error.
    #[must_use]
    pub const fn code(self) -> u32 {
        self as u32
    }
}

impl From<KaminoError> for ProgramError {
    fn from(error: KaminoError) -> Self {
        Self::Custom(error.code())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::error::{CODE_BASE, area};

    /// The adapter's area within the program's codes.
    const AREA: u32 = CODE_BASE | 0x0400;

    #[test]
    fn every_code_is_unique_and_in_code_order() {
        let codes: Vec<u32> = KaminoError::ALL.iter().map(|error| error.code()).collect();
        assert!(codes.windows(2).all(|pair| pair[0] < pair[1]), "{codes:x?}");
    }

    #[test]
    fn every_code_carries_the_base_and_the_area() {
        for error in KaminoError::ALL {
            assert_eq!(error.code() & 0xFFFF_0000, CODE_BASE, "{error:?}");
            assert_eq!(error.code() & 0xFFFF_FF00, AREA, "{error:?}");
            assert_eq!(
                area(error.code()).map(|area| area.name),
                Some("kamino"),
                "{error:?}"
            );
        }
    }

    #[test]
    fn codes_never_change() {
        // A changed line here breaks every client that knows the old code: add, never edit.
        let expected = [
            (KaminoError::WrongProgram, 0xBA11_0400),
            (KaminoError::NotKlendAccount, 0xBA11_0401),
            (KaminoError::WrongKlendAccountType, 0xBA11_0402),
            (KaminoError::WrongLendingMarket, 0xBA11_0403),
            (KaminoError::WrongObligation, 0xBA11_0404),
            (KaminoError::WrongReserve, 0xBA11_0405),
            (KaminoError::WrongReserveAccount, 0xBA11_0406),
            (KaminoError::WrongFarm, 0xBA11_0407),
            (KaminoError::WrongTokenAccount, 0xBA11_0408),
            (KaminoError::UnsupportedTokenProgram, 0xBA11_0409),
            (KaminoError::ObligationClosed, 0xBA11_040A),
            (KaminoError::ObligationStale, 0xBA11_040B),
            (KaminoError::PriceChecksMissing, 0xBA11_040C),
            (KaminoError::UnexpectedPosition, 0xBA11_040D),
        ];
        assert_eq!(
            KaminoError::ALL,
            expected.map(|(error, _)| error).as_slice(),
            "ALL lists every error in code order"
        );
        for (error, code) in expected {
            assert_eq!(error.code(), code, "{error:?}");
            assert_eq!(ProgramError::from(error), ProgramError::Custom(code));
        }
    }
}
