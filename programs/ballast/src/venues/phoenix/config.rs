//! `PhoenixConfig`: what a Ballast account pins for Phoenix when its owner opens the venue.
//!
//! What is the same for every Ballast account (the programs and the exchange's shared
//! accounts) is a program constant ([`super::address`]). What differs between accounts is
//! stored here, written once with the owner's signature and never changed (invariant 6):
//!
//! - the trader account. It is Eternal's program address of `["trader", Ballast account,
//!   [0, 0]]`, but deriving it costs a syscall on every call, while comparing a stored
//!   address costs nothing; the venue is opened only after Phoenix has created it for the
//!   Ballast account, so the stored address is Phoenix's own;
//! - the markets the account may trade. Each Phoenix market has its own order book and
//!   splines account, Phoenix lists and delists markets without a Ballast upgrade, and the
//!   owner picks the markets that hedge the account's collateral.

use bytemuck::{Pod, Zeroable};
use pinocchio::pubkey::Pubkey;

use super::error::PhoenixError;
use crate::state::pod::PodU32;
use crate::state::{VenueConfig, VenueKind};

/// Markets a Ballast account may pin.
pub const MAX_MARKETS: usize = 3;

/// A Phoenix perp market: the accounts an order on it names, and the asset Phoenix keeps
/// the position in.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Pod, Zeroable)]
#[repr(C)]
pub struct PhoenixMarket {
    /// The market's order book.
    pub orderbook: Pubkey,
    /// The market's splines: Eternal's program address of `["spline", orderbook]`.
    pub splines: Pubkey,
    /// Phoenix's id of the market's asset, which positions and per-asset views name
    /// (SOL 0, BTC 1 and ETH 2 on mainnet).
    pub asset_id: PodU32,
}

impl PhoenixMarket {
    /// The market with these accounts and asset.
    #[must_use]
    pub fn new(orderbook: Pubkey, splines: Pubkey, asset_id: u32) -> Self {
        Self {
            orderbook,
            splines,
            asset_id: asset_id.into(),
        }
    }

    /// Phoenix's id of the market's asset.
    #[must_use]
    pub const fn asset_id(&self) -> u32 {
        self.asset_id.get()
    }

    /// An entry of [`PhoenixConfig::markets`] holds a market if its order book is set: no
    /// market is created with an order book of zero, which is the System program's address.
    fn is_used(&self) -> bool {
        self.orderbook != [0; 32]
    }
}

/// What a Ballast account pins for Phoenix, laid out in its trading slot.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Pod, Zeroable)]
#[repr(C)]
pub struct PhoenixConfig {
    /// The account's Phoenix trader account, whose authority is the Ballast account.
    pub trader_account: Pubkey,
    /// The markets the account may trade, in the order the owner gave them, then entries of
    /// zero.
    pub markets: [PhoenixMarket; MAX_MARKETS],
    /// Zero. Room for later fields.
    pub reserved: [u8; 20],
}

impl VenueConfig for PhoenixConfig {
    const KIND: VenueKind = VenueKind::Phoenix;
    const VERSION: u8 = 1;
}

impl PhoenixConfig {
    /// The configuration of a Ballast account with `trader_account` and `markets`.
    ///
    /// # Errors
    /// - [`PhoenixError::WrongTraderAccount`] for a trader account of zero;
    /// - [`PhoenixError::InvalidMarkets`] for no market, more than [`MAX_MARKETS`], an
    ///   order book or splines account of zero, or an order book, splines account or asset
    ///   that appears twice.
    pub fn new(trader_account: Pubkey, markets: &[PhoenixMarket]) -> Result<Self, PhoenixError> {
        if trader_account == [0; 32] {
            return Err(PhoenixError::WrongTraderAccount);
        }
        if markets.is_empty() || markets.len() > MAX_MARKETS {
            return Err(PhoenixError::InvalidMarkets);
        }
        let mut config = Self {
            trader_account,
            ..Self::zeroed()
        };
        for (at, (entry, market)) in config.markets.iter_mut().zip(markets).enumerate() {
            let earlier = markets.get(..at).unwrap_or_default();
            let repeated = earlier.iter().any(|other| {
                other.orderbook == market.orderbook
                    || other.splines == market.splines
                    || other.asset_id == market.asset_id
            });
            if !market.is_used()
                || market.splines == [0; 32]
                || market.splines == market.orderbook
                || repeated
            {
                return Err(PhoenixError::InvalidMarkets);
            }
            *entry = *market;
        }
        Ok(config)
    }

    /// The markets pinned, in order.
    pub fn markets(&self) -> impl Iterator<Item = &PhoenixMarket> {
        self.markets.iter().filter(|market| market.is_used())
    }

    /// The pinned market whose order book is `orderbook`, checked to have `splines`.
    ///
    /// # Errors
    /// [`PhoenixError::UnknownMarket`] if no pinned market has this order book and these
    /// splines.
    pub fn market(
        &self,
        orderbook: &Pubkey,
        splines: &Pubkey,
    ) -> Result<&PhoenixMarket, PhoenixError> {
        self.markets()
            .find(|market| market.orderbook == *orderbook && market.splines == *splines)
            .ok_or(PhoenixError::UnknownMarket)
    }
}

#[cfg(test)]
pub(crate) mod tests {
    use core::mem::offset_of;

    use super::*;
    use crate::error::BallastError;
    use crate::state::{BallastAccount, VENUE_CONFIG_LEN, VenueSlot};

    pub(crate) const TRADER: Pubkey = [0x70; 32];

    /// A market with order book `[n; 32]`, splines `[n + 1; 32]` and asset `n`.
    pub(crate) fn market(n: u8) -> PhoenixMarket {
        PhoenixMarket::new([n; 32], [n.wrapping_add(1); 32], u32::from(n))
    }

    #[test]
    fn the_layout_is_fixed() {
        // Clients and the indexer read these offsets; a change here needs a new VERSION.
        assert_eq!(size_of::<PhoenixConfig>(), VENUE_CONFIG_LEN);
        assert_eq!(align_of::<PhoenixConfig>(), 1);
        assert_eq!(offset_of!(PhoenixConfig, trader_account), 0);
        assert_eq!(offset_of!(PhoenixConfig, markets), 32);
        assert_eq!(offset_of!(PhoenixConfig, reserved), 236);
        assert_eq!(size_of::<PhoenixMarket>(), 68);
        assert_eq!(offset_of!(PhoenixMarket, orderbook), 0);
        assert_eq!(offset_of!(PhoenixMarket, splines), 32);
        assert_eq!(offset_of!(PhoenixMarket, asset_id), 64);
    }

    #[test]
    fn the_venue_is_phoenix_in_its_first_layout() {
        assert_eq!(PhoenixConfig::KIND, VenueKind::Phoenix);
        assert_eq!(PhoenixConfig::VERSION, 1);
    }

    #[test]
    fn a_configuration_keeps_the_owners_markets_in_order() {
        let config = PhoenixConfig::new(TRADER, &[market(9), market(3)]).unwrap();
        assert_eq!(config.trader_account, TRADER);
        assert_eq!(
            config.markets,
            [market(9), market(3), PhoenixMarket::zeroed()]
        );
        assert_eq!(config.reserved, [0; 20]);
        assert_eq!(
            config.markets().copied().collect::<Vec<_>>(),
            [market(9), market(3)]
        );
        let bytes = bytemuck::bytes_of(&config);
        assert_eq!(bytes[32..64], [9; 32]);
        assert_eq!(bytes[96..100], 9u32.to_le_bytes());
        assert_eq!(bytes[100..132], [3; 32]);
        assert!(bytes[168..].iter().all(|byte| *byte == 0));
    }

    #[test]
    fn invalid_markets_are_refused() {
        let zeroed = PhoenixMarket::zeroed();
        let no_splines = PhoenixMarket::new([1; 32], [0; 32], 1);
        let one_account = PhoenixMarket::new([1; 32], [1; 32], 1);
        let same_book = PhoenixMarket::new([1; 32], [5; 32], 5);
        let same_splines = PhoenixMarket::new([5; 32], [2; 32], 5);
        let same_asset = PhoenixMarket::new([5; 32], [6; 32], 1);
        let cases: [&[PhoenixMarket]; 8] = [
            &[],
            &[market(1), market(3), market(5), market(7)],
            &[zeroed],
            &[no_splines],
            &[one_account],
            &[market(1), same_book],
            &[market(1), same_splines],
            &[market(1), same_asset],
        ];
        for markets in cases {
            assert_eq!(
                PhoenixConfig::new(TRADER, markets),
                Err(PhoenixError::InvalidMarkets),
                "{markets:?}"
            );
        }
        assert_eq!(
            PhoenixConfig::new([0; 32], &[market(1)]),
            Err(PhoenixError::WrongTraderAccount)
        );
        // SOL's asset id is zero: a market may have it.
        let sol = PhoenixMarket::new([1; 32], [2; 32], 0);
        assert!(PhoenixConfig::new(TRADER, &[sol]).is_ok());
    }

    #[test]
    fn only_pinned_markets_are_found() {
        let config = PhoenixConfig::new(TRADER, &[market(1), market(4)]).unwrap();
        assert_eq!(config.market(&[4; 32], &[5; 32]), Ok(&market(4)));
        assert_eq!(config.market(&[1; 32], &[2; 32]), Ok(&market(1)));
        // A pinned order book with another market's splines.
        assert_eq!(
            config.market(&[1; 32], &[5; 32]),
            Err(PhoenixError::UnknownMarket)
        );
        assert_eq!(
            config.market(&[7; 32], &[8; 32]),
            Err(PhoenixError::UnknownMarket)
        );
        // The unused entry is all zero, as is the System program's address: it is no market.
        assert_eq!(
            config.market(&[0; 32], &[0; 32]),
            Err(PhoenixError::UnknownMarket)
        );
    }

    #[test]
    fn the_configuration_lives_in_the_trading_slot() {
        let config = PhoenixConfig::new(TRADER, &[market(1)]).unwrap();
        let mut account = BallastAccount::zeroed();
        assert_eq!(
            account.venue::<PhoenixConfig>(),
            Err(BallastError::VenueNotOpen)
        );
        account.open_venue(&config).unwrap();
        assert_eq!(account.trading.kind, VenueKind::Phoenix as u8);
        assert_eq!(account.trading.config_version, 1);
        assert_eq!(account.lending, VenueSlot::zeroed());
        assert_eq!(account.venue::<PhoenixConfig>(), Ok(&config));
    }
}
