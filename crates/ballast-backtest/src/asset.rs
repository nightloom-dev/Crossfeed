//! The crypto assets JLP holds and the hedge shorts, and a map with one value per asset.

/// An asset of JLP that the hedge shorts on Phoenix.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum Asset {
    /// Solana.
    Sol,
    /// Ether.
    Eth,
    /// Bitcoin.
    Btc,
}

impl Asset {
    /// Every asset, in a fixed order.
    pub const ALL: [Self; 3] = [Self::Sol, Self::Eth, Self::Btc];

    /// Ticker, as the price data names it.
    #[must_use]
    pub const fn symbol(self) -> &'static str {
        match self {
            Self::Sol => "SOL",
            Self::Eth => "ETH",
            Self::Btc => "BTC",
        }
    }
}

/// One value per asset.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Hash)]
pub struct PerAsset<T> {
    /// The value for SOL.
    pub sol: T,
    /// The value for ETH.
    pub eth: T,
    /// The value for BTC.
    pub btc: T,
}

impl<T> PerAsset<T> {
    /// The value for `asset`.
    #[must_use]
    pub const fn get(&self, asset: Asset) -> &T {
        match asset {
            Asset::Sol => &self.sol,
            Asset::Eth => &self.eth,
            Asset::Btc => &self.btc,
        }
    }

    /// The value for `asset`, to change.
    pub const fn get_mut(&mut self, asset: Asset) -> &mut T {
        match asset {
            Asset::Sol => &mut self.sol,
            Asset::Eth => &mut self.eth,
            Asset::Btc => &mut self.btc,
        }
    }

    /// A map of `f` applied to every asset.
    pub fn from_fn(mut f: impl FnMut(Asset) -> T) -> Self {
        Self {
            sol: f(Asset::Sol),
            eth: f(Asset::Eth),
            btc: f(Asset::Btc),
        }
    }

    /// A map of `f` applied to every asset; the first error stops it.
    ///
    /// # Errors
    /// The first error `f` returns.
    pub fn try_from_fn<E>(mut f: impl FnMut(Asset) -> Result<T, E>) -> Result<Self, E> {
        Ok(Self {
            sol: f(Asset::Sol)?,
            eth: f(Asset::Eth)?,
            btc: f(Asset::Btc)?,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn values_follow_their_asset() {
        assert_eq!(Asset::ALL.map(Asset::symbol), ["SOL", "ETH", "BTC"]);
        let mut map = PerAsset::from_fn(Asset::symbol);
        assert_eq!(*map.get(Asset::Eth), "ETH");
        *map.get_mut(Asset::Btc) = "bitcoin";
        assert_eq!(map.btc, "bitcoin");
        let failed: Result<PerAsset<u8>, &str> =
            PerAsset::try_from_fn(|a| if a == Asset::Eth { Err("no") } else { Ok(1) });
        assert_eq!(failed, Err("no"));
    }
}
