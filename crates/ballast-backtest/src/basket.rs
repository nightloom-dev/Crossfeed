//! The collateral as a basket of the assets its price follows.

use ballast_math::{BPS_ONE, Bps, Rounding, Usd};

use crate::num::{Qty, add, bps_of, div, mul, sub, usd, wide};
use crate::{Asset, Error, PerAsset, Prices};

/// A collateral token as a basket: a stable part plus fixed amounts of SOL, ETH and BTC
/// per token.
///
/// - **JLP.** Jupiter's pool holds SOL, ETH, BTC and stablecoins, so JLP's price follows
///   the crypto in it. Within a backtest window the amounts per JLP are fixed. Over weeks
///   the pool's composition returns to its target weights, so each window starts from the
///   weights again. Fee income and traders' profit and loss also move JLP's price; the
///   model leaves them out, and the yield backtest counts them beside a run
///   ([`crate::income`]). The amounts are what the pool holds, not JLP's delta, which
///   is smaller when its traders are long (`docs/research/yield-backtest.md`).
/// - **JitoSOL**, a liquid staking token, is all SOL: a fixed amount of SOL per token.
///   Staking raises that amount by about 0.02% a day; the model leaves it out, and the
///   yield backtest counts it beside a run.
/// - **USDC** is all stable.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Basket {
    stable: Usd,
    /// Each asset in one token, in 10^-18 of the asset: one JLP holds only a few
    /// thousand billionths of a BTC, too coarse to price it.
    tokens: PerAsset<i128>,
}

/// 10^-18 of an asset per token, in billionths of the asset per billionth of a token.
const FINE: i128 = 1_000_000_000_000_000_000;
/// [`FINE`] per basis point of weight: `FINE / 10_000`.
const FINE_PER_BPS: i128 = 100_000_000_000_000;

impl Basket {
    /// Share of JLP's price in each asset, measured on mainnet on 2026-12-03 from
    /// Jupiter's custody accounts (`docs/research/kamino-jupiter.md`, section 10).
    /// The rest, 37.70%, is stablecoins.
    pub const JLP_WEIGHTS: PerAsset<Bps> = PerAsset {
        sol: Bps::new(4_558),
        eth: Bps::new(756),
        btc: Bps::new(916),
    };

    /// JLP's price at that measurement: $3.4720.
    pub const JLP_PRICE: Usd = Usd::from_micros(3_472_000);

    /// The weights of a token whose price is all SOL, such as JitoSOL.
    pub const SOL_ONLY: PerAsset<Bps> = PerAsset {
        sol: Bps::ONE,
        eth: Bps::new(0),
        btc: Bps::new(0),
    };

    /// SOL per JitoSOL on 2026-10-31: Kamino's main market priced JitoSOL at $124.6419
    /// and SOL at $95.2098 at the end of that day (`fetch_rates.py`).
    pub const JITOSOL_IN_SOL: Bps = Bps::new(13_091);

    /// USDC: one dollar, no crypto.
    pub const USDC: Self = Self {
        stable: Usd::from_micros(1_000_000),
        tokens: PerAsset {
            sol: 0,
            eth: 0,
            btc: 0,
        },
    };

    /// A basket worth `price` at `prices` that holds `weights` of that value in each
    /// asset and the rest in stablecoins.
    ///
    /// # Errors
    /// [`Error::Opening`] if the weights add up to more than 100%;
    /// [`Error::Overflow`] on extreme values or a price that is not positive.
    pub fn from_weights(
        price: Usd,
        weights: &PerAsset<Bps>,
        prices: &Prices,
    ) -> Result<Self, Error> {
        let mut crypto = 0_i128;
        let tokens = PerAsset::try_from_fn(|asset| {
            let weight = i128::from(weights.get(asset).get());
            crypto = add(crypto, weight)?;
            if weight == 0 {
                return Ok(0);
            }
            // price × weight / asset price, in 10^-18 of the asset.
            let value = mul(mul(wide(price), weight)?, FINE_PER_BPS)?;
            div(value, wide(*prices.get(asset)), Rounding::Down)
        })?;
        let stable_share = sub(i128::from(BPS_ONE), crypto)?;
        if stable_share < 0 {
            return Err(Error::Opening("basket weights above 100%"));
        }
        let stable = div(
            mul(wide(price), stable_share)?,
            i128::from(BPS_ONE),
            Rounding::Down,
        )?;
        Ok(Self {
            stable: usd(stable)?,
            tokens,
        })
    }

    /// JLP at its measured weights ([`Self::JLP_WEIGHTS`]), worth [`Self::JLP_PRICE`] at
    /// `prices`.
    ///
    /// # Errors
    /// As [`Self::from_weights`].
    pub fn jlp(prices: &Prices) -> Result<Self, Error> {
        Self::from_weights(Self::JLP_PRICE, &Self::JLP_WEIGHTS, prices)
    }

    /// JitoSOL: [`Self::JITOSOL_IN_SOL`] SOL per token.
    ///
    /// # Errors
    /// As [`Self::from_weights`].
    pub fn jitosol(prices: &Prices) -> Result<Self, Error> {
        let price = usd(bps_of(
            wide(prices.sol),
            Self::JITOSOL_IN_SOL,
            Rounding::Down,
        )?)?;
        Self::from_weights(price, &Self::SOL_ONLY, prices)
    }

    /// The price of one token at `prices`, rounded down.
    ///
    /// # Errors
    /// [`Error::Overflow`] on extreme values.
    pub fn price(&self, prices: &Prices) -> Result<Usd, Error> {
        let mut crypto = 0;
        for asset in Asset::ALL {
            crypto = add(
                crypto,
                mul(*self.tokens.get(asset), wide(*prices.get(asset)))?,
            )?;
        }
        usd(add(wide(self.stable), div(crypto, FINE, Rounding::Down)?)?)
    }

    /// The SOL, ETH and BTC that `amount` of the token holds, rounded down.
    ///
    /// # Errors
    /// [`Error::Overflow`] on extreme values.
    pub fn held(&self, amount: Qty) -> Result<PerAsset<Qty>, Error> {
        PerAsset::try_from_fn(|asset| {
            div(
                mul(*self.tokens.get(asset), amount.nanos())?,
                FINE,
                Rounding::Down,
            )
            .map(Qty::from_nanos)
        })
    }
}

#[cfg(test)]
#[allow(clippy::arithmetic_side_effects)]
mod tests {
    use super::*;
    use crate::num::NANO;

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
    fn the_basket_is_worth_its_price_where_it_starts() {
        let basket = Basket::jlp(&prices()).unwrap();
        assert_eq!(basket.price(&prices()).unwrap(), Basket::JLP_PRICE);
        // One JLP holds 45.58% of $3.472 in SOL at $100.
        let held = basket.held(Qty::from_nanos(NANO)).unwrap();
        assert_eq!(held.sol, Qty::from_nanos(15_825_376));
        assert_eq!(held.btc, Qty::from_nanos(6_360));
    }

    #[test]
    fn the_price_follows_each_asset_by_its_weight() {
        let basket = Basket::from_weights(usd(10), &Basket::JLP_WEIGHTS, &prices()).unwrap();
        let mut up = prices();
        up.sol = usd(110);
        // SOL +10% moves JLP by 10% of SOL's 45.58% weight.
        assert_eq!(basket.price(&up).unwrap(), Usd::from_micros(10_455_800));
        // Everything −100%: only the stable part is left.
        let zero = PerAsset::from_fn(|_| Usd::ZERO);
        assert_eq!(basket.price(&zero).unwrap(), Usd::from_micros(3_770_000));
    }

    #[test]
    fn jitosol_is_all_sol_and_usdc_none() {
        let jitosol = Basket::jitosol(&prices()).unwrap();
        // 1.3091 SOL per JitoSOL at $100.
        assert_eq!(
            jitosol.price(&prices()).unwrap(),
            Usd::from_micros(130_910_000)
        );
        let held = jitosol.held(Qty::from_nanos(NANO)).unwrap();
        assert_eq!(held.sol, Qty::from_nanos(1_309_100_000));
        assert_eq!((held.eth, held.btc), (Qty::ZERO, Qty::ZERO));
        let mut down = prices();
        down.sol = usd(50);
        down.btc = usd(1);
        assert_eq!(jitosol.price(&down).unwrap(), Usd::from_micros(65_455_000));
        // USDC holds a dollar whatever crypto does.
        assert_eq!(Basket::USDC.price(&down).unwrap(), usd(1));
        assert_eq!(
            Basket::USDC.held(Qty::from_nanos(NANO)).unwrap(),
            PerAsset::default()
        );
    }

    #[test]
    fn weights_above_one_are_refused() {
        let heavy = PerAsset::from_fn(|_| Bps::new(4_000));
        assert!(Basket::from_weights(usd(1), &heavy, &prices()).is_err());
    }
}
