//! Market makers' quotes: the splines Phoenix matches orders against besides its book's
//! resting orders.
//!
//! A spline is one market maker's ladder of quotes on a market: a mid price, and on each side
//! regions of size at tick offsets from it. A region lives a few dozen slots past the
//! spline's last update (24 to 60 on the snapshot's SOL market), and its market maker updates
//! the spline about as often. Nobody updates it on the fork, so after a warp only the book's
//! resting orders would be left, at the snapshot's prices. The fork therefore treats a
//! spline's update stamp as it treats the market's price stamps: whenever it brings the
//! market's price state to the current slot, each spline stays as much older than the mark
//! price as it was ([`requote`]). A ladder that quoted at the snapshot keeps quoting, and one
//! that had lapsed stays lapsed. When a test moves the market's price, each ladder moves with
//! it, as its market maker centres it on the moved price.
//!
//! Offsets come from Phoenix's published account views (`phoenix-rise-accounts`): each spline
//! is decoded through them and matched to its bytes before it is written, and its new bytes
//! are decoded again before they are kept.

use std::mem::size_of;
use std::ops::Range;

use phoenix_rise_accounts::spline_collection::{Spline, SplineCollection};
use phoenix_rise_math::Ticks;

use super::layout;
use crate::{ForkError, Scale};

/// The account's header, before its splines.
const HEADER_LEN: usize = 112;
/// A spline.
const SPLINE_LEN: usize = size_of::<Spline>();
/// Where a spline keeps its mid price, in ticks.
const MID_PRICE_AT: usize = 40;
/// Where a spline keeps the slot its market maker last updated it at.
const UPDATED_AT: usize = 64;
/// A stamp's bytes.
const STAMP_LEN: usize = size_of::<u64>();

/// Moves every spline of `data`, a market's splines account: its update stamp `slots`
/// later, unless it is unset (zero), and its mid price by `scale`, if there is one.
///
/// # Errors
///
/// [`ForkError::Layout`] if `data` is not a splines account as Phoenix's views read one, or a
/// spline is not where this module reads and writes it; [`ForkError::OutOfRange`] if a stamp
/// or price leaves what Phoenix represents. `data` may then be part written: the caller keeps
/// it only on success.
pub(super) fn requote(
    data: &mut [u8],
    slots: u64,
    scale: Option<Scale>,
    symbol: &str,
) -> Result<(), ForkError> {
    let account = format!("the {symbol} market's splines");
    let splines = SplineCollection::try_from_account_bytes(data)
        .map_err(|error| layout(&account, error))?
        .iter()
        .collect::<Result<Vec<Spline>, _>>()
        .map_err(|error| layout(&account, error))?;
    for (index, spline) in splines.iter().enumerate() {
        let bytes = spline_range(index)
            .and_then(|range| data.get_mut(range))
            .ok_or_else(|| layout(&account, format!("spline {index} is out of bounds")))?;
        if bytes != bytemuck::bytes_of(spline) {
            return Err(layout(
                &account,
                format!("spline {index} is not at the expected offset"),
            ));
        }
        let updated = match spline.user_update_slot() {
            0 => 0,
            slot => slot.checked_add(slots).ok_or_else(|| {
                ForkError::OutOfRange(format!("{account}: a stamp at {slot} moved {slots} later"))
            })?,
        };
        let mid = spline.mid_price().as_inner();
        let mid = match scale {
            Some(scale) => price(scale.apply(mid)?, &account)?,
            None => mid,
        };
        write(bytes, UPDATED_AT, updated);
        write(bytes, MID_PRICE_AT, mid);
        let moved: Spline =
            bytemuck::try_pod_read_unaligned(bytes).map_err(|error| layout(&account, error))?;
        if moved.user_update_slot() != updated || moved.mid_price().as_inner() != mid {
            return Err(layout(
                &account,
                "a spline's mid price and update stamp are not at the expected offsets",
            ));
        }
    }
    Ok(())
}

/// Where spline `index` sits in the account.
fn spline_range(index: usize) -> Option<Range<usize>> {
    let start = index.checked_mul(SPLINE_LEN)?.checked_add(HEADER_LEN)?;
    Some(start..start.checked_add(SPLINE_LEN)?)
}

/// `ticks`, checked to be a price Phoenix represents.
fn price(ticks: u64, account: &str) -> Result<u64, ForkError> {
    Ticks::new_checked(ticks)
        .map(|_| ticks)
        .map_err(|_| ForkError::OutOfRange(format!("{account}: a mid price of {ticks} ticks")))
}

/// Writes `value` at `at` in a spline's bytes; both offsets are inside a spline.
fn write(spline: &mut [u8], at: usize, value: u64) {
    if let Some(field) = at
        .checked_add(STAMP_LEN)
        .and_then(|end| spline.get_mut(at..end))
    {
        field.copy_from_slice(&value.to_le_bytes());
    }
}

#[cfg(test)]
mod tests {
    use phoenix_rise_accounts::PhoenixAccount;

    use super::*;

    /// Where the header keeps the number of splines, and the market's symbol.
    const COUNT_AT: usize = 72;
    const SYMBOL_AT: usize = 40;

    /// A spline of `mid` ticks its market maker last updated at `updated`.
    fn spline(mid: u64, updated: u64) -> Vec<u8> {
        let mut bytes = vec![0; SPLINE_LEN];
        write(&mut bytes, MID_PRICE_AT, mid);
        write(&mut bytes, UPDATED_AT, updated);
        bytes
    }

    /// A splines account of `splines`, with room for one more, as Phoenix allocates them.
    fn account(splines: &[Vec<u8>]) -> Vec<u8> {
        let mut data = vec![0; HEADER_LEN];
        data[..8].copy_from_slice(&PhoenixAccount::SplineCollection.discriminant());
        data[SYMBOL_AT..SYMBOL_AT + 3].copy_from_slice(b"SOL");
        let count = u32::try_from(splines.len()).unwrap();
        data[COUNT_AT..COUNT_AT + 4].copy_from_slice(&count.to_le_bytes());
        for spline in splines {
            data.extend_from_slice(spline);
        }
        data.extend_from_slice(&[0; SPLINE_LEN]);
        data
    }

    /// Each spline's mid price and update stamp, as Phoenix's view reads them.
    fn read(data: &[u8]) -> Vec<(u64, u64)> {
        SplineCollection::try_from_account_bytes(data)
            .unwrap()
            .iter()
            .map(|spline| {
                let spline = spline.unwrap();
                (spline.mid_price().as_inner(), spline.user_update_slot())
            })
            .collect()
    }

    #[test]
    fn the_offsets_are_where_phoenixs_view_reads() {
        assert_eq!(SPLINE_LEN, 1_336);
        let data = account(&[spline(7_021, 477_144_285)]);
        assert_eq!(read(&data), [(7_021, 477_144_285)]);
    }

    #[test]
    fn a_requote_keeps_each_spline_as_old_and_moves_it_with_the_price() {
        // A ladder quoting now, one that lapsed long ago, one stamped in the far future, and
        // one never used.
        let mut data = account(&[
            spline(7_021, 1_000),
            spline(7_025, 100),
            spline(7_015, 1_796_338_106_648_466),
            spline(0, 0),
        ]);
        let spare = data[data.len() - SPLINE_LEN..].to_vec();

        requote(&mut data, 150, Some(Scale::percent(200)), "SOL").unwrap();
        assert_eq!(
            read(&data),
            [
                (14_042, 1_150),
                (14_050, 250),
                (14_030, 1_796_338_106_648_616),
                (0, 0),
            ]
        );
        // Room past the splines Phoenix counts is left as it was.
        assert_eq!(data[data.len() - SPLINE_LEN..], spare[..]);
    }

    #[test]
    fn a_restamp_alone_moves_no_price() {
        let mut data = account(&[spline(7_021, 1_000)]);
        requote(&mut data, 0, None, "SOL").unwrap();
        assert_eq!(read(&data), [(7_021, 1_000)]);
    }

    #[test]
    fn a_mid_price_beyond_32_bits_is_refused() {
        let mut data = account(&[spline(u64::from(u32::MAX), 1_000)]);
        let error = requote(&mut data, 0, Some(Scale::percent(101)), "SOL").unwrap_err();
        assert!(
            matches!(&error, ForkError::OutOfRange(reason) if reason.contains("SOL")),
            "{error}"
        );
    }

    #[test]
    fn an_account_that_is_not_a_splines_account_is_refused() {
        let mut data = account(&[spline(7_021, 1_000)]);
        data[0] ^= 1;
        let error = requote(&mut data, 150, None, "SOL").unwrap_err();
        assert!(matches!(error, ForkError::Layout { .. }), "{error}");
    }
}
