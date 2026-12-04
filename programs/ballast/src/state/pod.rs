//! Little-endian integers stored as bytes, so account layouts have no alignment and no padding.
//!
//! Account data is read in place. With every field a byte array, a layout is the same on SBF
//! and on the host, and a view over any byte slice of the right length is valid.

use bytemuck::{Pod, Zeroable};

macro_rules! pod_int {
    ($(#[$doc:meta])* $name:ident, $int:ty, $len:literal) => {
        $(#[$doc])*
        #[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Pod, Zeroable)]
        #[repr(transparent)]
        pub struct $name([u8; $len]);

        impl $name {
            /// Zero.
            pub const ZERO: Self = Self([0; $len]);

            /// The stored value.
            #[must_use]
            pub const fn get(self) -> $int {
                <$int>::from_le_bytes(self.0)
            }

            /// The stored bytes, little-endian.
            #[must_use]
            pub const fn bytes(&self) -> &[u8; $len] {
                &self.0
            }
        }

        impl From<$int> for $name {
            fn from(value: $int) -> Self {
                Self(value.to_le_bytes())
            }
        }

        impl From<$name> for $int {
            fn from(value: $name) -> Self {
                value.get()
            }
        }
    };
}

pod_int!(
    /// A `u16` stored little-endian.
    PodU16,
    u16,
    2
);
pod_int!(
    /// A `u32` stored little-endian.
    PodU32,
    u32,
    4
);
pod_int!(
    /// A `u64` stored little-endian.
    PodU64,
    u64,
    8
);
pod_int!(
    /// An `i64` stored little-endian.
    PodI64,
    i64,
    8
);

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn values_round_trip_little_endian() {
        assert_eq!(PodU16::from(0x0102).get(), 0x0102);
        assert_eq!(bytemuck::bytes_of(&PodU16::from(0x0102)), [0x02, 0x01]);
        assert_eq!(PodU32::from(u32::MAX).get(), u32::MAX);
        assert_eq!(PodU64::from(u64::MAX - 1).get(), u64::MAX - 1);
        assert_eq!(PodI64::from(i64::MIN).get(), i64::MIN);
        assert_eq!(
            bytemuck::bytes_of(&PodI64::from(-2)),
            [0xFE, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF]
        );
    }

    #[test]
    fn zeroed_means_zero() {
        assert_eq!(PodU64::zeroed().get(), 0);
        assert_eq!(PodI64::default().get(), 0);
    }
}
