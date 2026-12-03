//! How values of `ballast_math` are written into slots and read back.
//! The codes are listed in the crate documentation.

use ballast_math::{
    Action, Bps, DeleverageOrder, LendingBand, LendingHealth, MathError, Mode, Portfolio, Settings,
    SettingsError, TradingBand, TradingHealth, Usd,
};

use crate::io::{ACTION, PORTFOLIO, SETTINGS};

/// Why a call failed. An export returns the code; success is zero or more.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[repr(i32)]
pub(crate) enum Error {
    Overflow = -1,
    InvalidDivisor = -2,
    NegativeValue = -3,
    TradingBand = -10,
    LendingBand = -11,
    BorrowCap = -12,
    Slippage = -13,
    ReturnThreshold = -14,
    /// A slot holds a value its field cannot take, such as an unknown mode.
    BadInput = -20,
}

impl Error {
    /// The status an export returns for this error.
    pub(crate) const fn code(self) -> i32 {
        self as i32
    }
}

impl From<MathError> for Error {
    fn from(error: MathError) -> Self {
        match error {
            MathError::Overflow => Self::Overflow,
            MathError::InvalidDivisor => Self::InvalidDivisor,
            MathError::NegativeValue => Self::NegativeValue,
            MathError::InvalidSettings(error) => error.into(),
        }
    }
}

impl From<SettingsError> for Error {
    fn from(error: SettingsError) -> Self {
        match error {
            SettingsError::TradingBand => Self::TradingBand,
            SettingsError::LendingBand => Self::LendingBand,
            SettingsError::BorrowCap => Self::BorrowCap,
            SettingsError::Slippage => Self::Slippage,
            SettingsError::ReturnThreshold => Self::ReturnThreshold,
        }
    }
}

/// Modes by code.
pub(crate) const MODES: [Mode; 3] = [Mode::Off, Mode::WarnOnly, Mode::Protect];
/// Deleverage orders by code.
pub(crate) const ORDERS: [DeleverageOrder; 2] =
    [DeleverageOrder::TradingFirst, DeleverageOrder::LendingFirst];

fn pick<T: Copy, const N: usize>(table: &[T; N], code: i64) -> Result<T, Error> {
    usize::try_from(code)
        .ok()
        .and_then(|index| table.get(index))
        .copied()
        .ok_or(Error::BadInput)
}

fn bps(value: i64) -> Result<Bps, Error> {
    u32::try_from(value)
        .map(Bps::new)
        .map_err(|_| Error::BadInput)
}

/// Reads a portfolio. Negative values where the venue model allows none are
/// [`Error::NegativeValue`], as in `ballast_math`.
pub(crate) fn portfolio(values: [i64; PORTFOLIO]) -> Result<Portfolio, Error> {
    let [
        collateral,
        debt,
        allowed_debt,
        liquidation_debt,
        equity,
        maintenance,
        initial,
        notional,
        withdrawable,
    ] = values.map(Usd::from_micros);
    Ok(Portfolio {
        lending: LendingHealth::new(collateral, debt, allowed_debt, liquidation_debt)?,
        trading: TradingHealth::new(equity, maintenance, initial, notional, withdrawable)?,
    })
}

/// Writes a portfolio.
pub(crate) fn portfolio_slots(portfolio: &Portfolio) -> [i64; PORTFOLIO] {
    let (l, t) = (&portfolio.lending, &portfolio.trading);
    [
        l.collateral(),
        l.debt(),
        l.allowed_debt(),
        l.liquidation_debt(),
        t.equity(),
        t.maintenance(),
        t.initial(),
        t.notional(),
        t.withdrawable(),
    ]
    .map(Usd::micros)
}

/// Reads settings. Their consistency is checked by `ballast_math`, not here.
pub(crate) fn settings(values: [i64; SETTINGS]) -> Result<Settings, Error> {
    let [
        mode,
        min,
        target,
        max,
        lending_target,
        trigger,
        borrow_cap_ltv,
        return_threshold,
        max_slippage,
        deleverage_order,
    ] = values;
    Ok(Settings {
        mode: pick(&MODES, mode)?,
        trading: TradingBand {
            min: bps(min)?,
            target: bps(target)?,
            max: bps(max)?,
        },
        lending: LendingBand {
            target: bps(lending_target)?,
            trigger: bps(trigger)?,
            borrow_cap_ltv: bps(borrow_cap_ltv)?,
        },
        return_threshold: Usd::from_micros(return_threshold),
        max_slippage: bps(max_slippage)?,
        deleverage_order: pick(&ORDERS, deleverage_order)?,
    })
}

/// Reads an action: a kind and one value, which must be zero for kinds without one.
pub(crate) fn action([kind, value]: [i64; ACTION]) -> Result<Action, Error> {
    let usd = Usd::from_micros(value);
    Ok(match (kind, value) {
        (0, 0) => Action::None,
        (1, _) => Action::TopUpTrading { amount: usd },
        (2, _) => Action::RepayLending { amount: usd },
        (3, _) => Action::ReturnExcess { amount: usd },
        (4, _) => Action::ReduceTrading {
            fraction: bps(value)?,
        },
        (5, _) => Action::ReduceLending { collateral: usd },
        (6, 0) => Action::NoRemedy,
        _ => return Err(Error::BadInput),
    })
}

/// Writes an action.
pub(crate) fn action_slots(action: Action) -> [i64; ACTION] {
    match action {
        Action::None => [0, 0],
        Action::TopUpTrading { amount } => [1, amount.micros()],
        Action::RepayLending { amount } => [2, amount.micros()],
        Action::ReturnExcess { amount } => [3, amount.micros()],
        Action::ReduceTrading { fraction } => [4, i64::from(fraction.get())],
        Action::ReduceLending { collateral } => [5, collateral.micros()],
        Action::NoRemedy => [6, 0],
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn actions_round_trip() {
        let usd = Usd::from_micros(-7);
        for action in [
            Action::None,
            Action::TopUpTrading { amount: usd },
            Action::RepayLending { amount: usd },
            Action::ReturnExcess { amount: usd },
            Action::ReduceTrading {
                fraction: Bps::new(u32::MAX),
            },
            Action::ReduceLending { collateral: usd },
            Action::NoRemedy,
        ] {
            assert_eq!(super::action(action_slots(action)), Ok(action));
        }
    }

    #[test]
    fn values_outside_a_field_are_bad_input() {
        let valid = [2, 13_000, 15_000, 20_000, 7_000, 8_000, 7_500, 0, 100, 1];
        assert!(settings(valid).is_ok());
        for (slot, bad) in [(0, 3), (0, -1), (1, -1), (8, 0x1_0000_0000), (9, 2)] {
            let mut values = valid;
            values[slot] = bad;
            assert_eq!(
                settings(values),
                Err(Error::BadInput),
                "slot {slot} = {bad}"
            );
        }
        for slots in [
            [0, 1],
            [6, -1],
            [7, 0],
            [-1, 0],
            [4, -1],
            [4, 0x1_0000_0000],
        ] {
            assert_eq!(super::action(slots), Err(Error::BadInput), "{slots:?}");
        }
    }

    #[test]
    fn negative_money_is_the_math_error() {
        let mut values = [0; PORTFOLIO];
        assert!(portfolio(values).is_ok());
        values[4] = -1; // equity may be negative
        assert!(portfolio(values).is_ok());
        values[0] = -1;
        assert_eq!(portfolio(values), Err(Error::NegativeValue));
    }

    #[test]
    fn every_math_error_has_its_own_code() {
        let errors = [
            MathError::Overflow,
            MathError::InvalidDivisor,
            MathError::NegativeValue,
            MathError::InvalidSettings(SettingsError::TradingBand),
            MathError::InvalidSettings(SettingsError::LendingBand),
            MathError::InvalidSettings(SettingsError::BorrowCap),
            MathError::InvalidSettings(SettingsError::Slippage),
            MathError::InvalidSettings(SettingsError::ReturnThreshold),
        ];
        let codes = errors.map(|e| Error::from(e).code());
        assert_eq!(codes, [-1, -2, -3, -10, -11, -12, -13, -14]);
        assert_eq!(Error::BadInput.code(), -20);
    }
}
