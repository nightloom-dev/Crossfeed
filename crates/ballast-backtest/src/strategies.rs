//! The strategies of the first wave (`ballast-plan.md`, phase 9) as the backtest opens
//! them, with the default settings the scenario tests check.
//!
//! - **9.1 "JLP without SOL price"**: JLP in Kamino's JLP market, the shorts of its SOL,
//!   ETH and BTC on Phoenix; 1× or 2× ([`jlp`]).
//! - **9.2 "Trading account"**: collateral in Kamino and positions of the owner's choice
//!   on Phoenix, with margin borrowed as it is needed ([`trading`]). It has no template
//!   of positions, so the tests take a few typical ones.
//! - **9.3 "LST yield without SOL price"**: JitoSOL in Kamino's main market and a short
//!   of its SOL on Phoenix ([`lst`]).
//!
//! The program opens only Kamino's JLP market (`open_kamino` pins it), so 9.3, and 9.2
//! with JitoSOL or USDC as collateral, need a change to the program first
//! ([`Collateral::opens_today`]).

use ballast_math::{Bps, DeleverageOrder, LendingBand, Mode, Settings, TradingBand, Usd};

use crate::engine::{Policy, Record, Run, run};
use crate::rates::Reserve;

use crate::{
    Account, Bar, Basket, Book, Error, KaminoParams, Marks, Opening, PerAsset, PhoenixParams,
    Prices, Venues,
};

/// The collateral a strategy holds on Kamino.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum Collateral {
    /// JLP in Kamino's JLP market.
    Jlp,
    /// JitoSOL in Kamino's main market.
    JitoSol,
    /// USDC in Kamino's main market.
    Usdc,
}

impl Collateral {
    /// The token's name.
    #[must_use]
    pub const fn name(self) -> &'static str {
        match self {
            Self::Jlp => "JLP",
            Self::JitoSol => "JitoSOL",
            Self::Usdc => "USDC",
        }
    }

    /// The token as a basket of the assets its price follows, at `prices`.
    ///
    /// # Errors
    /// [`Error::Overflow`] on extreme prices.
    pub fn basket(self, prices: &Prices) -> Result<Basket, Error> {
        match self {
            Self::Jlp => Basket::jlp(prices),
            Self::JitoSol => Basket::jitosol(prices),
            Self::Usdc => Ok(Basket::USDC),
        }
    }

    /// Kamino's parameters for the token as collateral and USDC as debt.
    #[must_use]
    pub const fn kamino(self) -> KaminoParams {
        match self {
            Self::Jlp => KaminoParams::JLP_MARKET,
            Self::JitoSol => KaminoParams::MAIN_JITOSOL,
            Self::Usdc => KaminoParams::MAIN_USDC,
        }
    }

    /// The owner's borrow cap by default, as LTV: room above the opening for top-ups,
    /// and below the Kamino band's trigger (85% of the liquidation threshold), so that
    /// at the cap the rule closes part of the positions before Kamino needs it to.
    #[must_use]
    pub const fn borrow_cap(self) -> Bps {
        match self {
            // The JLP market's trigger is at 72.25% LTV.
            Self::Jlp => Bps::new(5_000),
            // The main market's for JitoSOL is at 62.05%, for USDC at 76.5%.
            Self::JitoSol => Bps::new(6_000),
            Self::Usdc => Bps::new(7_000),
        }
    }

    /// True if the program can open the strategy today: `open_kamino` opens only the
    /// JLP market's JLP reserve.
    #[must_use]
    pub const fn opens_today(self) -> bool {
        matches!(self, Self::Jlp)
    }

    /// The Kamino reserves the account uses: where its collateral lies, and the USDC it
    /// borrows, in the same market.
    #[must_use]
    pub const fn reserves(self) -> (Reserve, Reserve) {
        match self {
            Self::Jlp => (Reserve::JlpMarketJlp, Reserve::JlpMarketUsdc),
            Self::JitoSol => (Reserve::MainJitoSol, Reserve::MainUsdc),
            Self::Usdc => (Reserve::MainUsdc, Reserve::MainUsdc),
        }
    }

    /// True if the token earns more than its basket: JLP its pool's fees, JitoSOL its
    /// staking. Not USDC, which the models count as a dollar.
    #[must_use]
    pub const fn has_own_yield(self) -> bool {
        !matches!(self, Self::Usdc)
    }
}

/// A strategy: its collateral, how it opens and the autopilot's settings.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Strategy {
    /// A short name for tables and the command line.
    pub key: &'static str,
    /// What it is.
    pub name: &'static str,
    /// The plan's item: 9.1, 9.2 or 9.3.
    pub item: &'static str,
    /// The collateral on Kamino.
    pub collateral: Collateral,
    /// How it opens.
    pub opening: Opening,
    /// The autopilot's settings.
    pub settings: Settings,
}

/// What replaying a strategy did.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Replay {
    /// The run: the account at the end, the metrics and what was recorded.
    pub run: Run,
    /// The account's net value as it opened, at the first minute's closes.
    pub opened: Usd,
    /// Its net value at the last minute's closes.
    pub closed: Usd,
}

impl Strategy {
    /// The autopilot with the strategy's settings, checking every `interval` minutes.
    #[must_use]
    pub const fn autopilot(&self, interval: u32) -> Policy {
        Policy::Autopilot {
            settings: self.settings,
            interval,
        }
    }

    /// Opens the strategy at the first minute's closes of `bars` and replays them with
    /// `policy`, the venues seeing `marks`.
    ///
    /// # Errors
    /// [`Error::Data`] for no bars; otherwise as [`Account::open`] and [`run`].
    pub fn replay(
        &self,
        bars: &[Bar],
        policy: &Policy,
        marks: Marks,
        record: Record,
    ) -> Result<Replay, Error> {
        let (Some(first), Some(last)) = (bars.first(), bars.last()) else {
            return Err(Error::Data("an empty window".to_owned()));
        };
        let basket = self.collateral.basket(&first.close)?;
        let venues = self.venues(marks);
        let account = Account::open(&self.opening, &venues, &basket, &first.close)?;
        let opened = account.net_value(&venues, &basket, &first.close)?;
        let run = run(account, bars, &venues, &basket, policy, record)?;
        let closed = run.account.net_value(&venues, &basket, &last.close)?;
        Ok(Replay {
            run,
            opened,
            closed,
        })
    }

    /// The venues for the strategy's collateral, with the liquidation checks seeing
    /// `marks`.
    #[must_use]
    pub const fn venues(&self, marks: Marks) -> Venues {
        Venues {
            kamino: self.collateral.kamino(),
            phoenix: PhoenixParams::MAINNET,
            trade_cost: TRADE_COST,
            marks,
        }
    }

    /// The strategy with the Phoenix band `band`, opening at its target.
    #[must_use]
    pub const fn with_trading_band(mut self, band: TradingBand) -> Self {
        self.settings.trading = band;
        self.opening.margin_ratio = band.target;
        self
    }
}

/// The capital every strategy opens with: $10,000.
pub const CAPITAL: Usd = Usd::from_micros(10_000_000_000);

/// What a reduction pays: 0.5% of what it closes or sells, as in the study of
/// `docs/research/backtest.md`. The autopilot's slippage limit is the same.
pub const TRADE_COST: Bps = Bps::new(50);

/// The Phoenix band by default: 600% / 900% / 1500% of maintenance margin
/// (`docs/research/backtest.md`, band E). The account opens at its target.
pub const TRADING_BAND: TradingBand = TradingBand {
    min: Bps::new(60_000),
    target: Bps::new(90_000),
    max: Bps::new(150_000),
};

/// A wider Phoenix band: 800% / 1200% / 2000% of maintenance margin.
pub const WIDER_BAND: TradingBand = TradingBand {
    min: Bps::new(80_000),
    target: Bps::new(120_000),
    max: Bps::new(200_000),
};

/// The widest Phoenix band the scenario tests replay: 1000% / 1500% / 2500% of
/// maintenance margin. It survives every wick of every episode
/// (`docs/research/crash-scenarios.md`).
pub const WIDEST_BAND: TradingBand = TradingBand {
    min: Bps::new(100_000),
    target: Bps::new(150_000),
    max: Bps::new(250_000),
};

/// The return threshold by default: 0.5% of the capital, $50 per $10,000.
pub const RETURN_THRESHOLD: Usd = Usd::from_micros(50_000_000);

/// The settings by default, with the borrow cap `cap`.
#[must_use]
pub const fn settings(cap: Bps) -> Settings {
    Settings {
        mode: Mode::Protect,
        trading: TRADING_BAND,
        lending: LendingBand {
            target: Bps::new(7_000),
            trigger: Bps::new(8_500),
            borrow_cap_ltv: cap,
        },
        return_threshold: RETURN_THRESHOLD,
        max_slippage: TRADE_COST,
        deleverage_order: DeleverageOrder::TradingFirst,
    }
}

/// 9.1 "JLP without SOL price" at `leverage` (1× or 2×, in basis points): the borrow cap
/// is 50% LTV at 1× and 75% at 2×, which opens at 61–64%
/// (`docs/research/backtest.md`).
#[must_use]
pub const fn jlp(leverage: Bps) -> Strategy {
    let doubled = leverage.get() > 10_000;
    Strategy {
        key: if doubled { "jlp-2x" } else { "jlp-1x" },
        name: if doubled {
            "JLP without SOL price, 2×"
        } else {
            "JLP without SOL price, 1×"
        },
        item: "9.1",
        collateral: Collateral::Jlp,
        opening: Opening {
            capital: CAPITAL,
            leverage,
            book: Book::Hedge(Bps::ONE),
            margin_ratio: TRADING_BAND.target,
        },
        settings: settings(if doubled {
            Bps::new(7_500)
        } else {
            Collateral::Jlp.borrow_cap()
        }),
    }
}

/// 9.3 "LST yield without SOL price": JitoSOL at 1× and a short of all its SOL.
#[must_use]
pub const fn lst() -> Strategy {
    Strategy {
        key: "lst",
        name: "JitoSOL without SOL price",
        item: "9.3",
        collateral: Collateral::JitoSol,
        opening: Opening {
            capital: CAPITAL,
            leverage: Bps::ONE,
            book: Book::Hedge(Bps::ONE),
            margin_ratio: TRADING_BAND.target,
        },
        settings: settings(Collateral::JitoSol.borrow_cap()),
    }
}

/// 9.2 "Trading account" with `collateral` and positions of `exposure` (notional per
/// asset in basis points of the capital, positive long).
#[must_use]
pub const fn trading(
    key: &'static str,
    name: &'static str,
    collateral: Collateral,
    exposure: PerAsset<i64>,
) -> Strategy {
    Strategy {
        key,
        name,
        item: "9.2",
        collateral,
        opening: Opening {
            capital: CAPITAL,
            leverage: Bps::ONE,
            book: Book::Exposure(exposure),
            margin_ratio: TRADING_BAND.target,
        },
        settings: settings(collateral.borrow_cap()),
    }
}

/// SOL alone, `share` of the capital: positive long.
const fn sol(share: i64) -> PerAsset<i64> {
    PerAsset {
        sol: share,
        eth: 0,
        btc: 0,
    }
}

/// The strategies the scenario tests replay, with their default settings: 9.1 at 1× and
/// 2×, 9.3, and four trading accounts whose positions are worth the capital or twice it.
pub const STRATEGIES: [Strategy; 7] = [
    jlp(Bps::ONE),
    jlp(Bps::new(20_000)),
    lst(),
    trading(
        "trade-jlp-long",
        "JLP, long SOL 1×",
        Collateral::Jlp,
        sol(10_000),
    ),
    trading(
        "trade-jlp-short",
        "JLP, short SOL 1×",
        Collateral::Jlp,
        sol(-10_000),
    ),
    trading(
        "trade-usdc-long",
        "USDC, long SOL 2×",
        Collateral::Usdc,
        sol(20_000),
    ),
    trading(
        "trade-usdc-short",
        "USDC, short SOL 2×",
        Collateral::Usdc,
        sol(-20_000),
    ),
];

#[cfg(test)]
#[allow(clippy::arithmetic_side_effects)]
mod tests {
    use super::*;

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

    #[test]
    fn every_default_is_valid_and_opens_within_its_cap() {
        let mut keys = std::collections::HashSet::new();
        for strategy in &STRATEGIES {
            assert!(keys.insert(strategy.key), "{}", strategy.key);
            strategy.settings.validate().unwrap();
            let basket = strategy.collateral.basket(&prices()).unwrap();
            let venues = strategy.venues(Marks::Extremes);
            let account = Account::open(&strategy.opening, &venues, &basket, &prices()).unwrap();
            let lending = account
                .portfolio(&venues, &basket, &prices())
                .unwrap()
                .lending;
            // The opening leaves room to borrow for top-ups.
            let ltv = account.kamino.debt.micros() * 10_000 / lending.collateral().micros();
            assert!(
                ltv < i64::from(strategy.settings.lending.borrow_cap_ltv.get()),
                "{}: {ltv}",
                strategy.key
            );
            // The cap is below the trigger, where the rule starts to deleverage, except
            // at 2× JLP: it opens at 61–64% LTV, too close to the trigger at 72.25% to
            // leave room for top-ups below it (`docs/research/backtest.md`).
            let trigger = i64::from(strategy.collateral.kamino().liquidation_ltv.get()) * 85 / 100;
            assert_eq!(
                i64::from(strategy.settings.lending.borrow_cap_ltv.get()) < trigger,
                strategy.key != "jlp-2x",
                "{}",
                strategy.key
            );
        }
    }

    #[test]
    fn every_default_opens_at_the_default_band() {
        // The reports replay each band with `with_trading_band`, the default among them.
        for strategy in &STRATEGIES {
            assert_eq!(strategy.with_trading_band(TRADING_BAND), *strategy);
        }
    }

    #[test]
    fn the_books_open_as_described() {
        let lst = lst();
        let basket = lst.collateral.basket(&prices()).unwrap();
        let venues = lst.venues(Marks::Extremes);
        let account = Account::open(&lst.opening, &venues, &basket, &prices()).unwrap();
        // A short of every SOL in the JitoSOL: $10,000 at $100, within rounding.
        let ratio = account.hedge_ratio(&basket, &prices()).unwrap().unwrap();
        assert!((9_999..=10_000).contains(&ratio), "{ratio}");
        let short = account.phoenix.positions.sol.size.nanos();
        assert!(
            (-100_000_000_000..-99_999_990_000).contains(&short),
            "{short}"
        );
        // Margin at 900% of SOL's maintenance, 2% of the notional: $1,800 borrowed.
        assert!((account.kamino.debt.micros() - 1_800_000_000).abs() < 10_000);

        let long = STRATEGIES[5];
        let basket = long.collateral.basket(&prices()).unwrap();
        let venues = long.venues(Marks::Extremes);
        let account = Account::open(&long.opening, &venues, &basket, &prices()).unwrap();
        // Long $20,000 of SOL against $10,000 of USDC, which holds no crypto.
        assert_eq!(
            account.phoenix.positions.sol.size.nanos(),
            200 * 1_000_000_000
        );
        assert_eq!(account.hedge_ratio(&basket, &prices()).unwrap(), None);
        assert_eq!(account.kamino.debt, usd(3_600));
        assert!(Collateral::Jlp.opens_today() && !Collateral::Usdc.opens_today());
    }
}
