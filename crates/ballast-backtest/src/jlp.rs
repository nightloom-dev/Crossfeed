//! JLP's price as a basket of the tokens the pool holds.

use ballast_math::{BPS_ONE, Bps, Rounding, Usd};

use crate::num::{Qty, add, div, mul, sub, usd, wide};
use crate::{Asset, Error, PerAsset, Prices};

/// JLP as a basket: a stable part plus fixed amounts of SOL, ETH and BTC per JLP.
///
/// Jupiter's pool holds SOL, ETH, BTC and stablecoins, so JLP's price follows the
/// crypto in it. Within a backtest window the amounts per JLP are fixed. Over weeks
/// the pool's composition returns to its target weights, so each window starts from
/// the weights again. Fee income and traders' profit and loss also move JLP's price;
/// the model leaves them out.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Jlp {
    stable: Usd,
    /// Each token in one JLP, in 10^-18 of a token: one JLP holds only a few
    /// thousand billionths of a BTC, too coarse to price it.
    tokens: PerAsset<i128>,
}

/// 10^-18 of a token per JLP, in billionths of a token per billionth of a JLP.
const FINE: i128 = 1_000_000_000_000_000_000;
/// [`FINE`] per basis point of weight: `FINE / 10_000`.
const FINE_PER_BPS: i128 = 100_000_000_000_000;

impl Jlp {
    /// Share of JLP's price in each asset, measured on mainnet on 2026-12-03 from
    /// Jupiter's custody accounts (`docs/research/kamino-jupiter.md`, section 10).
    /// The rest, 37.70%, is stablecoins.
    pub const WEIGHTS: PerAsset<Bps> = PerAsset {
        sol: Bps::new(4_558),
        eth: Bps::new(756),
        btc: Bps::new(916),
    };

    /// JLP's price at that measurement: $3.4720.
    pub const PRICE: Usd = Usd::from_micros(3_472_000);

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
            // price × weight / asset price, in 10^-18 of a token.
            let value = mul(mul(wide(price), weight)?, FINE_PER_BPS)?;
            div(value, wide(*prices.get(asset)), Rounding::Down)
        })?;
        let stable_share = sub(i128::from(BPS_ONE), crypto)?;
        if stable_share < 0 {
            return Err(Error::Opening("JLP weights above 100%"));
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

    /// The price of one JLP at `prices`, rounded down.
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

    /// The SOL, ETH and BTC that `amount` of JLP holds, rounded down.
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
        let jlp = Jlp::from_weights(Jlp::PRICE, &Jlp::WEIGHTS, &prices()).unwrap();
        assert_eq!(jlp.price(&prices()).unwrap(), Jlp::PRICE);
        // One JLP holds 45.58% of $3.472 in SOL at $100.
        let held = jlp.held(Qty::from_nanos(NANO)).unwrap();
        assert_eq!(held.sol, Qty::from_nanos(15_825_376));
        assert_eq!(held.btc, Qty::from_nanos(6_360));
    }

    #[test]
    fn the_price_follows_each_asset_by_its_weight() {
        let jlp = Jlp::from_weights(usd(10), &Jlp::WEIGHTS, &prices()).unwrap();
        let mut up = prices();
        up.sol = usd(110);
        // SOL +10% moves JLP by 10% of SOL's 45.58% weight.
        assert_eq!(jlp.price(&up).unwrap(), Usd::from_micros(10_455_800));
        // Everything −100%: only the stable part is left.
        let zero = PerAsset::from_fn(|_| Usd::ZERO);
        assert_eq!(jlp.price(&zero).unwrap(), Usd::from_micros(3_770_000));
    }

    #[test]
    fn weights_above_one_are_refused() {
        let heavy = PerAsset::from_fn(|_| Bps::new(4_000));
        assert!(Jlp::from_weights(usd(1), &heavy, &prices()).is_err());
    }
}
