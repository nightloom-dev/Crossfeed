//! The strategy account: a Kamino obligation, a Phoenix trader account and idle USDC,
//! opened as one of the strategies of `ballast.md`, section 3.4.

use ballast_math::{Action, BPS_ONE, Bps, Portfolio, Rounding, Usd};

use crate::kamino::{KaminoParams, Obligation};
use crate::num::{Qty, add, bps_of, div, mul, sub, usd, usd_add, wide};
use crate::phoenix::{PhoenixParams, Position, Trader};
use crate::{Asset, Basket, Error, PerAsset, Prices};

/// Which prices within a minute the venues' liquidation checks see.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Marks {
    /// The minute's worst prices for the account: every spot wick reaches the venues.
    /// The default, and pessimistic: the venues price from oracles and their own
    /// books, which smooth a single exchange's wicks.
    Extremes,
    /// Only the minute's closing prices: no wick reaches the venues. Optimistic.
    Closes,
}

/// The venues' parameters and the cost of trading on them.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Venues {
    /// Kamino's market for the collateral.
    pub kamino: KaminoParams,
    /// Phoenix's perpetual markets.
    pub phoenix: PhoenixParams,
    /// Cost of a market order or a swap, as a share of what it trades: fees, spread and
    /// price impact.
    pub trade_cost: Bps,
    /// Which prices the liquidation checks see.
    pub marks: Marks,
}

impl Venues {
    /// Mainnet parameters on 2026-12-03, with JLP in Kamino's JLP market, trades costing
    /// `trade_cost` and every wick reaching the liquidation checks.
    #[must_use]
    pub const fn mainnet(trade_cost: Bps) -> Self {
        Self {
            kamino: KaminoParams::JLP_MARKET,
            phoenix: PhoenixParams::MAINNET,
            trade_cost,
            marks: Marks::Extremes,
        }
    }
}

/// What Phoenix holds when the account opens.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Book {
    /// Shorts of this share of the SOL, ETH and BTC the collateral holds: the hedge of
    /// "JLP without SOL price" and "LST yield without SOL price".
    Hedge(Bps),
    /// Positions of these notionals at the opening prices, in basis points of the
    /// capital: positive long, negative short. The positions of a trading account.
    Exposure(PerAsset<i64>),
}

/// A strategy as the owner opens it.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Opening {
    /// The owner's own money, all of it in the collateral token.
    pub capital: Usd,
    /// Value of collateral held per dollar of capital. 1× holds the capital; 2× borrows
    /// as much again to buy more, as Kamino Multiply does.
    pub leverage: Bps,
    /// What Phoenix holds.
    pub book: Book,
    /// Phoenix margin at opening, as `equity / maintenance`. Phoenix needs at least its
    /// initial margin (200% of maintenance) to open, so no less is deposited.
    pub margin_ratio: Bps,
}

/// What executing an action did.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Executed {
    /// Paid for closing positions or selling collateral.
    pub cost: Usd,
}

/// An account holding the strategy.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Account {
    /// Collateral and USDC debt.
    pub kamino: Obligation,
    /// Margin and positions.
    pub phoenix: Trader,
    /// USDC held outside both venues: proceeds of collateral sales beyond the debt.
    pub idle: Usd,
}

impl Account {
    /// Opens the strategy at `prices`. Collateral worth the capital times the leverage
    /// goes to Kamino. Kamino lends the difference and the Phoenix margin. The margin goes
    /// to Phoenix, which opens the book: the hedge of the collateral's crypto, or the
    /// trading account's positions.
    ///
    /// # Errors
    /// [`Error::Opening`] if the strategy does not fit Kamino's maximum LTV or its
    /// parameters make no sense; [`Error::Overflow`] on extreme values.
    pub fn open(
        opening: &Opening,
        venues: &Venues,
        basket: &Basket,
        prices: &Prices,
    ) -> Result<Self, Error> {
        if opening.leverage.get() < BPS_ONE {
            return Err(Error::Opening("leverage below 1×"));
        }
        if !opening.capital.is_positive() {
            return Err(Error::Opening("no capital"));
        }
        let value = bps_of(wide(opening.capital), opening.leverage, Rounding::Down)?;
        let collateral = Qty::worth(usd(value)?, basket.price(prices)?, Rounding::Down)?;
        let held = basket.held(collateral)?;
        let positions = PerAsset::try_from_fn(|asset| {
            let price = *prices.get(asset);
            // Sizes round toward zero.
            let size = match opening.book {
                Book::Hedge(share) => {
                    sub(0, bps_of(held.get(asset).nanos(), share, Rounding::Down)?)?
                }
                Book::Exposure(shares) => {
                    let share = *shares.get(asset);
                    let notional = div(
                        mul(wide(opening.capital), i128::from(share.unsigned_abs()))?,
                        i128::from(BPS_ONE),
                        Rounding::Down,
                    )?;
                    let size = Qty::worth(usd(notional)?, price, Rounding::Down)?.nanos();
                    if share < 0 { sub(0, size)? } else { size }
                }
            };
            Ok::<_, Error>(Position {
                size: Qty::from_nanos(size),
                entry: price,
            })
        })?;
        let mut phoenix = Trader {
            collateral: Usd::ZERO,
            positions,
        };
        let needs = phoenix.health(&venues.phoenix, prices)?;
        let margin = bps_of(
            wide(needs.maintenance()),
            opening.margin_ratio,
            Rounding::Up,
        )?
        .max(wide(needs.initial()));
        phoenix.collateral = usd(margin)?;
        let loan = sub(value, wide(opening.capital))?;
        let kamino = Obligation {
            collateral,
            debt: usd(add(loan, margin)?)?,
        };
        if kamino.debt
            > kamino
                .health(&venues.kamino, basket.price(prices)?)?
                .allowed_debt()
        {
            return Err(Error::Opening("the loan exceeds Kamino's maximum LTV"));
        }
        Ok(Self {
            kamino,
            phoenix,
            idle: Usd::ZERO,
        })
    }

    /// Both venues as the decision rule sees them, at `prices`.
    ///
    /// # Errors
    /// [`Error::Overflow`] on extreme values.
    pub fn portfolio(
        &self,
        venues: &Venues,
        basket: &Basket,
        prices: &Prices,
    ) -> Result<Portfolio, Error> {
        Ok(Portfolio {
            lending: self.kamino.health(&venues.kamino, basket.price(prices)?)?,
            trading: self.phoenix.health(&venues.phoenix, prices)?,
        })
    }

    /// What the account is worth at `prices`: collateral less debt, plus Phoenix equity
    /// and idle USDC.
    ///
    /// # Errors
    /// [`Error::Overflow`] on extreme values.
    pub fn net_value(
        &self,
        venues: &Venues,
        basket: &Basket,
        prices: &Prices,
    ) -> Result<Usd, Error> {
        let portfolio = self.portfolio(venues, basket, prices)?;
        let total = add(
            sub(wide(portfolio.lending.collateral()), wide(self.kamino.debt))?,
            add(wide(portfolio.trading.equity()), wide(self.idle))?,
        )?;
        usd(total)
    }

    /// Executes `action` at `prices`, as the program would: a top-up borrows on Kamino
    /// and deposits on Phoenix in one transaction; a repayment withdraws from Phoenix
    /// and repays Kamino; a reduction closes positions or sells collateral at the
    /// venues' trade cost.
    ///
    /// # Errors
    /// [`Error::Venue`] if a venue would refuse the action; [`Error::Overflow`] on
    /// extreme values.
    pub fn execute(
        &mut self,
        action: Action,
        venues: &Venues,
        basket: &Basket,
        prices: &Prices,
    ) -> Result<Executed, Error> {
        match action {
            Action::None | Action::NoRemedy => Ok(Executed::default()),
            Action::TopUpTrading { amount } => {
                self.kamino.borrow(amount)?;
                self.phoenix.deposit(amount)?;
                Ok(Executed::default())
            }
            Action::RepayLending { amount } | Action::ReturnExcess { amount } => {
                self.phoenix.withdraw(amount, &venues.phoenix, prices)?;
                let unused = self.kamino.repay(amount)?;
                self.idle = usd_add(self.idle, unused)?;
                Ok(Executed::default())
            }
            Action::ReduceTrading { fraction } => {
                let closed = self.phoenix.close(fraction, prices, venues.trade_cost)?;
                Ok(Executed { cost: closed.cost })
            }
            Action::ReduceLending { collateral } => {
                let sale = self.kamino.sell_and_repay(
                    collateral,
                    basket.price(prices)?,
                    venues.trade_cost,
                )?;
                self.idle = usd_add(self.idle, sale.leftover)?;
                Ok(Executed { cost: sale.cost })
            }
        }
    }

    /// Notional of all positions, long and short, at `prices`, for reports.
    ///
    /// # Errors
    /// [`Error::Overflow`] on extreme values.
    pub fn hedge_notional(&self, prices: &Prices) -> Result<Usd, Error> {
        let mut total = 0;
        for asset in Asset::ALL {
            let value = self
                .phoenix
                .positions
                .get(asset)
                .size
                .value(*prices.get(asset), Rounding::Up)?;
            total = add(total, wide(value).checked_abs().ok_or(Error::Overflow)?)?;
        }
        usd(total)
    }

    /// How much of the collateral's crypto the positions short, by value at `prices`, in
    /// basis points: 10,000 is neutral, less leaves the account long, more leaves it
    /// short. `None` without crypto in the collateral.
    ///
    /// # Errors
    /// [`Error::Overflow`] on extreme values.
    pub fn hedge_ratio(&self, basket: &Basket, prices: &Prices) -> Result<Option<i64>, Error> {
        let held = basket.held(self.kamino.collateral)?;
        let (mut crypto, mut shorts) = (0, 0);
        for asset in Asset::ALL {
            let price = *prices.get(asset);
            crypto = add(crypto, wide(held.get(asset).value(price, Rounding::Down)?))?;
            let size = self.phoenix.positions.get(asset).size;
            shorts = sub(shorts, wide(size.value(price, Rounding::Down)?))?;
        }
        if crypto <= 0 {
            return Ok(None);
        }
        let ratio = crate::num::ratio_bps(shorts, crypto)?;
        Ok(Some(i64::try_from(ratio).map_err(|_| Error::Overflow)?))
    }
}

#[cfg(test)]
#[allow(clippy::arithmetic_side_effects)]
mod tests {
    use super::*;
    use ballast_math::{DeleverageOrder, LendingBand, Mode, Settings, TradingBand, decide};

    fn usd(dollars: i64) -> Usd {
        Usd::from_micros(dollars * 1_000_000)
    }

    fn prices() -> Prices {
        PerAsset {
            sol: usd(100),
            eth: usd(2_000),
            btc: usd(50_000),
        }
    }

    fn opening(leverage: u32, margin_ratio: u32) -> Opening {
        Opening {
            capital: usd(10_000),
            leverage: Bps::new(leverage),
            book: Book::Hedge(Bps::ONE),
            margin_ratio: Bps::new(margin_ratio),
        }
    }

    fn venues() -> Venues {
        Venues::mainnet(Bps::new(50))
    }

    fn basket() -> Basket {
        Basket::jlp(&prices()).unwrap()
    }

    #[test]
    fn opening_hedges_the_crypto_in_jlp() {
        let account =
            Account::open(&opening(10_000, 60_000), &venues(), &basket(), &prices()).unwrap();
        // $10,000 of JLP holds $4,558 of SOL, $756 of ETH and $916 of BTC: the hedge
        // shorts the same, within rounding.
        let notional = account.hedge_notional(&prices()).unwrap();
        assert!(
            (notional.micros() - 6_230_000_000).abs() < 1_000,
            "{notional:?}"
        );
        let health = account
            .phoenix
            .health(&venues().phoenix, &prices())
            .unwrap();
        // Margin at six times maintenance; the debt is just the margin.
        assert_eq!(health.equity().micros(), health.maintenance().micros() * 6);
        assert_eq!(account.kamino.debt, account.phoenix.collateral);
        // A perfect hedge: the account's value does not move with crypto prices. JLP's
        // price is quoted to a micro-dollar, so 2,880 JLP move in steps of $0.003.
        let value = account.net_value(&venues(), &basket(), &prices()).unwrap();
        let mut up = prices();
        up.sol = usd(150);
        let moved = account.net_value(&venues(), &basket(), &up).unwrap();
        assert!(
            (value.micros() - moved.micros()).abs() < 3_000,
            "{value:?} {moved:?}"
        );
        // Neutral at any prices, within rounding; closing half the hedge halves it.
        assert!((9_999..=10_000).contains(&account.hedge_ratio(&basket(), &up).unwrap().unwrap()));
        let mut half = account;
        half.execute(
            Action::ReduceTrading {
                fraction: Bps::new(5_000),
            },
            &venues(),
            &basket(),
            &prices(),
        )
        .unwrap();
        assert!(
            (4_999..=5_000).contains(&half.hedge_ratio(&basket(), &prices()).unwrap().unwrap())
        );
        assert_eq!(
            Account::default()
                .hedge_ratio(&basket(), &prices())
                .unwrap(),
            None
        );
    }

    #[test]
    fn opening_needs_at_least_initial_margin_and_room_on_kamino() {
        let account =
            Account::open(&opening(10_000, 15_000), &venues(), &basket(), &prices()).unwrap();
        let health = account
            .phoenix
            .health(&venues().phoenix, &prices())
            .unwrap();
        assert_eq!(health.equity(), health.initial());
        // 6× JLP needs an LTV above 84%.
        assert!(Account::open(&opening(60_000, 60_000), &venues(), &basket(), &prices()).is_err());
        assert!(Account::open(&opening(9_000, 60_000), &venues(), &basket(), &prices()).is_err());
        let broke = Opening {
            capital: Usd::ZERO,
            ..opening(10_000, 60_000)
        };
        assert!(Account::open(&broke, &venues(), &basket(), &prices()).is_err());
    }

    #[test]
    fn executing_the_rule_moves_money_between_venues() {
        let settings = Settings {
            mode: Mode::Protect,
            trading: TradingBand {
                min: Bps::new(40_000),
                target: Bps::new(60_000),
                max: Bps::new(100_000),
            },
            lending: LendingBand {
                target: Bps::new(7_000),
                trigger: Bps::new(8_500),
                borrow_cap_ltv: Bps::new(5_000),
            },
            return_threshold: usd(100),
            max_slippage: Bps::new(50),
            deleverage_order: DeleverageOrder::TradingFirst,
        };
        let (venues, basket) = (venues(), basket());
        let mut account =
            Account::open(&opening(10_000, 60_000), &venues, &basket, &prices()).unwrap();
        // SOL +6%: the margin falls below 400% of maintenance (at about +4.8%), and the
        // rule tops it up.
        let mut up = prices();
        up.sol = usd(106);
        let action = decide(
            &account.portfolio(&venues, &basket, &up).unwrap(),
            &settings,
        )
        .unwrap();
        let Action::TopUpTrading { amount } = action else {
            panic!("{action:?}");
        };
        let debt = account.kamino.debt;
        account.execute(action, &venues, &basket, &up).unwrap();
        assert_eq!(account.kamino.debt, debt.checked_add(amount).unwrap());
        let after = account.portfolio(&venues, &basket, &up).unwrap();
        assert_eq!(decide(&after, &settings).unwrap(), Action::None);

        // Then SOL −10%: the short's profit goes back to repay the loan.
        let mut down = prices();
        down.sol = usd(90);
        let action = decide(
            &account.portfolio(&venues, &basket, &down).unwrap(),
            &settings,
        )
        .unwrap();
        assert!(matches!(action, Action::ReturnExcess { .. }), "{action:?}");
        let debt = account.kamino.debt;
        account.execute(action, &venues, &basket, &down).unwrap();
        assert!(account.kamino.debt < debt);

        // Reductions pay the trade cost.
        let done = account
            .execute(
                Action::ReduceTrading {
                    fraction: Bps::new(5_000),
                },
                &venues,
                &basket,
                &down,
            )
            .unwrap();
        assert!(done.cost.is_positive());
        let done = account
            .execute(
                Action::ReduceLending {
                    collateral: usd(100),
                },
                &venues,
                &basket,
                &down,
            )
            .unwrap();
        assert_eq!(done.cost, Usd::from_micros(500_000));
        assert_eq!(
            account
                .execute(Action::NoRemedy, &venues, &basket, &down)
                .unwrap(),
            Executed::default()
        );
    }
}
