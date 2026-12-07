//! Autopilot settings as stored in the account and sent in instruction data.

use ballast_math::{Bps, DeleverageOrder, LendingBand, Mode, Settings, TradingBand, Usd};
use bytemuck::{Pod, Zeroable};

use super::pod::{PodI64, PodU32};
use crate::error::BallastError;

/// How long a risk-increasing settings change waits before it can be applied: one hour.
///
/// A change toward safety applies at once (invariant 7, `docs/security/audit-package.md`
/// section 4). The delay means a mistaken or malicious "turn protection off" cannot take
/// effect unnoticed in the middle of a crash.
pub const SETTINGS_DELAY_SECONDS: i64 = 3_600;

/// [`Settings`] in a fixed byte layout. Enumerations are stored as one byte each.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Pod, Zeroable)]
#[repr(C)]
pub struct SettingsData {
    /// [`Mode`]: 0 off, 1 warn only, 2 protect.
    pub mode: u8,
    /// [`DeleverageOrder`]: 0 trading first, 1 lending first.
    pub deleverage_order: u8,
    /// Trading band minimum, in basis points of maintenance margin.
    pub trading_min: PodU32,
    /// Trading band target, in basis points of maintenance margin.
    pub trading_target: PodU32,
    /// Trading band maximum, in basis points of maintenance margin.
    pub trading_max: PodU32,
    /// Lending band target, in basis points of the liquidation debt.
    pub lending_target: PodU32,
    /// Lending band trigger, in basis points of the liquidation debt.
    pub lending_trigger: PodU32,
    /// Borrow cap, as an LTV in basis points of collateral.
    pub borrow_cap_ltv: PodU32,
    /// Maximum slippage for automatic reductions and swaps, in basis points.
    pub max_slippage: PodU32,
    /// Smallest excess worth returning from the trading venue, in micro-dollars.
    pub return_threshold: PodI64,
}

impl SettingsData {
    /// Size in bytes.
    pub const LEN: usize = size_of::<Self>();

    /// All zero: the value of settings never written.
    pub const ZERO: Self = Self {
        mode: 0,
        deleverage_order: 0,
        trading_min: PodU32::ZERO,
        trading_target: PodU32::ZERO,
        trading_max: PodU32::ZERO,
        lending_target: PodU32::ZERO,
        lending_trigger: PodU32::ZERO,
        borrow_cap_ltv: PodU32::ZERO,
        max_slippage: PodU32::ZERO,
        return_threshold: PodI64::ZERO,
    };

    /// Reads settings from exactly [`Self::LEN`] bytes of instruction data.
    ///
    /// # Errors
    /// [`BallastError::InvalidInstructionData`] if `bytes` has another length.
    pub fn read(bytes: &[u8]) -> Result<Self, BallastError> {
        bytemuck::try_pod_read_unaligned(bytes).map_err(|_| BallastError::InvalidInstructionData)
    }

    /// The settings these bytes hold, validated.
    ///
    /// # Errors
    /// An unknown mode or deleverage order, or settings that fail [`Settings::validate`].
    pub fn settings(&self) -> Result<Settings, BallastError> {
        let mode = match self.mode {
            0 => Mode::Off,
            1 => Mode::WarnOnly,
            2 => Mode::Protect,
            _ => return Err(BallastError::UnknownMode),
        };
        let deleverage_order = match self.deleverage_order {
            0 => DeleverageOrder::TradingFirst,
            1 => DeleverageOrder::LendingFirst,
            _ => return Err(BallastError::UnknownDeleverageOrder),
        };
        let settings = Settings {
            mode,
            trading: TradingBand {
                min: Bps::new(self.trading_min.get()),
                target: Bps::new(self.trading_target.get()),
                max: Bps::new(self.trading_max.get()),
            },
            lending: LendingBand {
                target: Bps::new(self.lending_target.get()),
                trigger: Bps::new(self.lending_trigger.get()),
                borrow_cap_ltv: Bps::new(self.borrow_cap_ltv.get()),
            },
            return_threshold: Usd::from_micros(self.return_threshold.get()),
            max_slippage: Bps::new(self.max_slippage.get()),
            deleverage_order,
        };
        settings.validate()?;
        Ok(settings)
    }
}

impl From<&Settings> for SettingsData {
    fn from(settings: &Settings) -> Self {
        Self {
            mode: match settings.mode {
                Mode::Off => 0,
                Mode::WarnOnly => 1,
                Mode::Protect => 2,
            },
            deleverage_order: match settings.deleverage_order {
                DeleverageOrder::TradingFirst => 0,
                DeleverageOrder::LendingFirst => 1,
            },
            trading_min: settings.trading.min.get().into(),
            trading_target: settings.trading.target.get().into(),
            trading_max: settings.trading.max.get().into(),
            lending_target: settings.lending.target.get().into(),
            lending_trigger: settings.lending.trigger.get().into(),
            borrow_cap_ltv: settings.lending.borrow_cap_ltv.get().into(),
            max_slippage: settings.max_slippage.get().into(),
            return_threshold: settings.return_threshold.micros().into(),
        }
    }
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;

    /// Sample settings: the backtested trading band of 600 / 900 / 1500% (band E of
    /// `docs/research/backtest.md`) and a lending band picked for the tests.
    pub(crate) fn sample() -> Settings {
        Settings {
            mode: Mode::Protect,
            trading: TradingBand {
                min: Bps::new(60_000),
                target: Bps::new(90_000),
                max: Bps::new(150_000),
            },
            lending: LendingBand {
                target: Bps::new(6_000),
                trigger: Bps::new(7_500),
                borrow_cap_ltv: Bps::new(5_000),
            },
            return_threshold: Usd::from_micros(50_000_000),
            max_slippage: Bps::new(50),
            deleverage_order: DeleverageOrder::TradingFirst,
        }
    }

    #[test]
    fn settings_round_trip_through_bytes() {
        let settings = sample();
        let data = SettingsData::from(&settings);
        let read = SettingsData::read(bytemuck::bytes_of(&data)).unwrap();
        assert_eq!(read.settings(), Ok(settings));
    }

    #[test]
    fn the_layout_is_fixed() {
        // Clients encode this layout; a change here is a new instruction and account version.
        let data = SettingsData::from(&sample());
        let bytes = bytemuck::bytes_of(&data);
        assert_eq!(SettingsData::LEN, 38);
        assert_eq!(bytes[..2], [2, 0]);
        assert_eq!(bytes[2..6], 60_000u32.to_le_bytes());
        assert_eq!(bytes[26..30], 50u32.to_le_bytes());
        assert_eq!(bytes[30..], 50_000_000i64.to_le_bytes());
    }

    #[test]
    fn every_enumeration_value_round_trips() {
        for mode in [Mode::Off, Mode::WarnOnly, Mode::Protect] {
            for order in [DeleverageOrder::TradingFirst, DeleverageOrder::LendingFirst] {
                let settings = Settings {
                    mode,
                    deleverage_order: order,
                    ..sample()
                };
                assert_eq!(SettingsData::from(&settings).settings(), Ok(settings));
            }
        }
    }

    #[test]
    fn unknown_enumeration_values_are_refused() {
        let mut data = SettingsData::from(&sample());
        data.mode = 3;
        assert_eq!(data.settings(), Err(BallastError::UnknownMode));
        let mut data = SettingsData::from(&sample());
        data.deleverage_order = 2;
        assert_eq!(data.settings(), Err(BallastError::UnknownDeleverageOrder));
    }

    #[test]
    fn inconsistent_settings_are_refused() {
        let mut data = SettingsData::from(&sample());
        data.trading_target = data.trading_max;
        assert_eq!(data.settings(), Err(BallastError::InvalidTradingBand));
    }

    #[test]
    fn a_wrong_length_is_refused() {
        let data = SettingsData::from(&sample());
        let bytes = bytemuck::bytes_of(&data);
        assert_eq!(
            SettingsData::read(&bytes[1..]),
            Err(BallastError::InvalidInstructionData)
        );
        let long = [bytes, &[0]].concat();
        assert_eq!(
            SettingsData::read(&long),
            Err(BallastError::InvalidInstructionData)
        );
    }
}
