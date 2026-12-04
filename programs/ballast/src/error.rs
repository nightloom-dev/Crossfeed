//! Errors of the program, each with a code that never changes.
//!
//! Every failure returns `ProgramError::Custom(code)`. Codes are `0xBA11_0000`
//! ([`CODE_BASE`]) plus an offset, grouped by area in blocks of 0x100, so a code read in a
//! transaction log (`custom program error: 0xba110101`) is recognisably Ballast's and names
//! its area.
//! A Kamino or Phoenix error that fails a CPI keeps that program's own code. Each venue
//! adapter has its own error type in its own area (ADR 0006): Kamino 0x04xx, Phoenix 0x05xx.
//!
//! Rules, which the program's tests check:
//! - a code is never reused or renumbered, even after its variant is removed;
//! - a variant goes into its area's block, after the last code used there.

use ballast_math::{MathError, SettingsError};
use pinocchio::program_error::ProgramError;

/// Added to every code. Read in hex as "BA11", for Ballast.
pub const CODE_BASE: u32 = 0xBA11_0000;

/// An area of the codes: a block of 0x100 codes above [`CODE_BASE`].
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Area {
    /// The block: the third byte of every code in the area, `0x01` in `0xBA11_01xx`.
    pub block: u8,
    /// What fails there.
    pub name: &'static str,
}

/// Every area with codes, in code order. References and clients group the codes by them.
pub const AREAS: &[Area] = &[
    Area {
        block: 0x00,
        name: "instruction data",
    },
    Area {
        block: 0x01,
        name: "accounts",
    },
    Area {
        block: 0x02,
        name: "settings",
    },
    Area {
        block: 0x03,
        name: "math",
    },
    Area {
        block: 0x04,
        name: "kamino",
    },
    Area {
        block: 0x05,
        name: "phoenix",
    },
];

/// The area of `code`, if it is one of the program's.
#[must_use]
pub fn area(code: u32) -> Option<&'static Area> {
    if code & 0xFFFF_0000 != CODE_BASE {
        return None;
    }
    let [_, _, block, _] = code.to_be_bytes();
    AREAS.iter().find(|area| area.block == block)
}

/// Why an instruction failed.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[repr(u32)]
pub enum BallastError {
    // Instruction data: 0x00xx.
    /// The first byte of the instruction data names no instruction.
    UnknownInstruction = 0xBA11_0001,
    /// The instruction's arguments are too short, too long or malformed.
    InvalidInstructionData = 0xBA11_0002,

    // Accounts: 0x01xx.
    /// The instruction got more or fewer accounts than it takes.
    WrongAccountCount = 0xBA11_0100,
    /// An account that must sign did not.
    MissingSignature = 0xBA11_0101,
    /// An account the instruction changes was passed read-only.
    NotWritable = 0xBA11_0102,
    /// An account is not owned by the program it must belong to.
    WrongAccountOwner = 0xBA11_0103,
    /// An account owned by this program is not a Ballast account: wrong discriminator or size.
    WrongAccountType = 0xBA11_0104,
    /// A Ballast account has a layout version this program does not know.
    UnsupportedAccountVersion = 0xBA11_0105,
    /// The signer is not the owner of the Ballast account.
    NotTheOwner = 0xBA11_0106,
    /// The program runs under an id other than its own.
    WrongProgramId = 0xBA11_0107,
    /// A venue slot of a Ballast account names a venue this program does not know.
    UnknownVenue = 0xBA11_0108,
    /// The venue slot the instruction uses is empty: the venue is not opened yet.
    VenueNotOpen = 0xBA11_0109,
    /// The venue slot holds another venue than the one the instruction works with.
    WrongVenue = 0xBA11_010A,
    /// The venue slot is not empty: a venue is opened once, and its addresses never change.
    VenueAlreadyOpen = 0xBA11_010B,
    /// The venue's configuration has a layout version this program does not read.
    UnsupportedVenueConfig = 0xBA11_010C,
    /// An account is not at the address the instruction expects: the program address of its
    /// seeds, or the address of a program the instruction calls.
    WrongAddress = 0xBA11_010D,
    /// The account the instruction creates already exists.
    AccountAlreadyExists = 0xBA11_010E,

    // Settings: 0x02xx.
    /// The trading band must satisfy `100% < min < target < max`.
    InvalidTradingBand = 0xBA11_0200,
    /// The lending band must satisfy `0 < target < trigger < 100%`.
    InvalidLendingBand = 0xBA11_0201,
    /// The borrow cap must be an LTV between 0% and 100%.
    InvalidBorrowCap = 0xBA11_0202,
    /// The maximum slippage is above the ceiling the program allows.
    SlippageTooHigh = 0xBA11_0203,
    /// The return threshold must not be negative.
    NegativeReturnThreshold = 0xBA11_0204,
    /// The autopilot mode is not one the program knows.
    UnknownMode = 0xBA11_0205,
    /// The deleverage order is not one the program knows.
    UnknownDeleverageOrder = 0xBA11_0206,
    /// There are no pending settings to apply.
    NoPendingSettings = 0xBA11_0207,
    /// The pending settings take effect later.
    SettingsNotDue = 0xBA11_0208,

    // Math: 0x03xx.
    /// A value does not fit its type.
    MathOverflow = 0xBA11_0300,
    /// A division by zero or by a negative value.
    InvalidDivisor = 0xBA11_0301,
    /// A value that must not be negative is negative.
    NegativeValue = 0xBA11_0302,
}

impl BallastError {
    /// Every error, in code order. The tests check codes against this list.
    pub const ALL: &[Self] = &[
        Self::UnknownInstruction,
        Self::InvalidInstructionData,
        Self::WrongAccountCount,
        Self::MissingSignature,
        Self::NotWritable,
        Self::WrongAccountOwner,
        Self::WrongAccountType,
        Self::UnsupportedAccountVersion,
        Self::NotTheOwner,
        Self::WrongProgramId,
        Self::UnknownVenue,
        Self::VenueNotOpen,
        Self::WrongVenue,
        Self::VenueAlreadyOpen,
        Self::UnsupportedVenueConfig,
        Self::WrongAddress,
        Self::AccountAlreadyExists,
        Self::InvalidTradingBand,
        Self::InvalidLendingBand,
        Self::InvalidBorrowCap,
        Self::SlippageTooHigh,
        Self::NegativeReturnThreshold,
        Self::UnknownMode,
        Self::UnknownDeleverageOrder,
        Self::NoPendingSettings,
        Self::SettingsNotDue,
        Self::MathOverflow,
        Self::InvalidDivisor,
        Self::NegativeValue,
    ];

    /// The code the program returns for this error.
    #[must_use]
    pub const fn code(self) -> u32 {
        self as u32
    }

    /// The area of the code.
    #[must_use]
    pub fn area(self) -> Option<&'static Area> {
        area(self.code())
    }
}

impl From<BallastError> for ProgramError {
    fn from(error: BallastError) -> Self {
        Self::Custom(error.code())
    }
}

impl From<SettingsError> for BallastError {
    fn from(error: SettingsError) -> Self {
        match error {
            SettingsError::TradingBand => Self::InvalidTradingBand,
            SettingsError::LendingBand => Self::InvalidLendingBand,
            SettingsError::BorrowCap => Self::InvalidBorrowCap,
            SettingsError::Slippage => Self::SlippageTooHigh,
            SettingsError::ReturnThreshold => Self::NegativeReturnThreshold,
        }
    }
}

impl From<MathError> for BallastError {
    fn from(error: MathError) -> Self {
        match error {
            MathError::Overflow => Self::MathOverflow,
            MathError::InvalidDivisor => Self::InvalidDivisor,
            MathError::NegativeValue => Self::NegativeValue,
            MathError::InvalidSettings(settings) => settings.into(),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::venues::kamino::KaminoError;
    use crate::venues::phoenix::PhoenixError;

    /// Every code the program returns, with the error type it belongs to: the core's and each
    /// venue adapter's (ADR 0006).
    fn every_code() -> Vec<(&'static str, u32)> {
        let core = BallastError::ALL
            .iter()
            .map(|error| ("BallastError", error.code()));
        let kamino = KaminoError::ALL
            .iter()
            .map(|error| ("KaminoError", error.code()));
        let phoenix = PhoenixError::ALL
            .iter()
            .map(|error| ("PhoenixError", error.code()));
        core.chain(kamino).chain(phoenix).collect()
    }

    #[test]
    fn every_code_is_unique_and_in_code_order() {
        let codes: Vec<u32> = BallastError::ALL.iter().map(|error| error.code()).collect();
        assert!(codes.windows(2).all(|pair| pair[0] < pair[1]), "{codes:x?}");
    }

    #[test]
    fn no_code_repeats_across_the_error_types() {
        let mut codes: Vec<u32> = every_code().into_iter().map(|(_, code)| code).collect();
        codes.sort_unstable();
        assert!(codes.windows(2).all(|pair| pair[0] < pair[1]), "{codes:x?}");
    }

    #[test]
    fn every_code_is_in_an_area_and_every_area_has_codes() {
        for (owner, code) in every_code() {
            assert!(area(code).is_some(), "{owner} 0x{code:08x}");
        }
        for listed in AREAS {
            assert!(
                every_code()
                    .iter()
                    .any(|&(_, code)| area(code) == Some(listed)),
                "{listed:?}"
            );
        }
        let blocks: Vec<u8> = AREAS.iter().map(|area| area.block).collect();
        assert!(
            blocks.windows(2).all(|pair| pair[0] < pair[1]),
            "{blocks:x?}"
        );
    }

    #[test]
    fn every_area_belongs_to_one_error_type() {
        for listed in AREAS {
            let mut owners: Vec<&str> = every_code()
                .into_iter()
                .filter(|&(_, code)| area(code) == Some(listed))
                .map(|(owner, _)| owner)
                .collect();
            owners.sort_unstable();
            owners.dedup();
            assert_eq!(owners.len(), 1, "{listed:?}: {owners:?}");
        }
    }

    #[test]
    fn a_code_outside_the_base_has_no_area() {
        assert_eq!(area(0x0000_0100), None);
        assert_eq!(area(0xBA12_0100), None);
        assert_eq!(area(CODE_BASE | 0xFF00), None);
        assert_eq!(
            area(CODE_BASE | 0x0101).map(|area| area.name),
            Some("accounts")
        );
    }

    #[test]
    fn every_code_carries_the_base() {
        for error in BallastError::ALL {
            assert_eq!(error.code() & 0xFFFF_0000, CODE_BASE, "{error:?}");
            assert_ne!(error.code(), CODE_BASE, "{error:?}");
        }
    }

    #[test]
    fn codes_never_change() {
        // A changed line here breaks every client that knows the old code: add, never edit.
        let expected = [
            (BallastError::UnknownInstruction, 0xBA11_0001),
            (BallastError::InvalidInstructionData, 0xBA11_0002),
            (BallastError::WrongAccountCount, 0xBA11_0100),
            (BallastError::MissingSignature, 0xBA11_0101),
            (BallastError::NotWritable, 0xBA11_0102),
            (BallastError::WrongAccountOwner, 0xBA11_0103),
            (BallastError::WrongAccountType, 0xBA11_0104),
            (BallastError::UnsupportedAccountVersion, 0xBA11_0105),
            (BallastError::NotTheOwner, 0xBA11_0106),
            (BallastError::WrongProgramId, 0xBA11_0107),
            (BallastError::UnknownVenue, 0xBA11_0108),
            (BallastError::VenueNotOpen, 0xBA11_0109),
            (BallastError::WrongVenue, 0xBA11_010A),
            (BallastError::VenueAlreadyOpen, 0xBA11_010B),
            (BallastError::UnsupportedVenueConfig, 0xBA11_010C),
            (BallastError::WrongAddress, 0xBA11_010D),
            (BallastError::AccountAlreadyExists, 0xBA11_010E),
            (BallastError::InvalidTradingBand, 0xBA11_0200),
            (BallastError::InvalidLendingBand, 0xBA11_0201),
            (BallastError::InvalidBorrowCap, 0xBA11_0202),
            (BallastError::SlippageTooHigh, 0xBA11_0203),
            (BallastError::NegativeReturnThreshold, 0xBA11_0204),
            (BallastError::UnknownMode, 0xBA11_0205),
            (BallastError::UnknownDeleverageOrder, 0xBA11_0206),
            (BallastError::NoPendingSettings, 0xBA11_0207),
            (BallastError::SettingsNotDue, 0xBA11_0208),
            (BallastError::MathOverflow, 0xBA11_0300),
            (BallastError::InvalidDivisor, 0xBA11_0301),
            (BallastError::NegativeValue, 0xBA11_0302),
        ];
        assert_eq!(
            expected.map(|(error, _)| error).as_slice(),
            BallastError::ALL
        );
        for (error, code) in expected {
            assert_eq!(
                ProgramError::from(error),
                ProgramError::Custom(code),
                "{error:?}"
            );
        }
    }

    #[test]
    fn math_and_settings_errors_keep_their_meaning() {
        assert_eq!(
            BallastError::from(MathError::Overflow),
            BallastError::MathOverflow
        );
        assert_eq!(
            BallastError::from(MathError::InvalidSettings(SettingsError::Slippage)),
            BallastError::SlippageTooHigh
        );
        assert_eq!(
            BallastError::from(SettingsError::ReturnThreshold),
            BallastError::NegativeReturnThreshold
        );
    }
}
