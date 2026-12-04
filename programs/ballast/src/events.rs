//! Events: what each instruction did, recorded as a call from this program to itself
//! (ADR 0005).
//!
//! An instruction emits its event as its last step: a CPI to this program whose data is
//! [`TAG`] and then the event, signed by [`AUTHORITY`]. Only this program can sign as
//! [`AUTHORITY`], and only in a call it makes itself, so an inner instruction to this program
//! signed by it was written by this program. Readers find events among a transaction's inner
//! instructions, which are never cut short. Logs are, silently, so events are not logged.
//!
//! The format is Anchor's, so tools that read Anchor events from an IDL can read these: the
//! tag is Anchor's `EVENT_IX_TAG` in little-endian order, and each event begins with the first
//! eight bytes of sha256("event:<Name>"). The fields follow packed and little-endian, which is
//! how Borsh lays out fixed-size fields.
//!
//! Every event begins with a [`Header`]. A new field goes at the end of an event and raises
//! its [`Event::VERSION`]; any other change makes a new event under a new name. Values of the
//! enumerations in events are only ever appended.

use ballast_math::{LendingHealth, TradingHealth, Usd};
use bytemuck::{Pod, Zeroable};
use pinocchio::pubkey::Pubkey;

use crate::buffer;
use crate::clock::Now;
use crate::instruction::AccountSpec;
use crate::state::pod::{PodI64, PodU32, PodU64};
use crate::state::{SettingsData, VenueKind};

/// The first bytes of an event's CPI data: sha256("anchor:event")[..8] sent little-endian, as
/// Anchor sends its `EVENT_IX_TAG`. No instruction tag is `0xE4`.
pub const TAG: [u8; 8] = [0xE4, 0x45, 0xA5, 0x2E, 0x51, 0xCB, 0x9A, 0x1D];

/// The seed of [`AUTHORITY`].
pub const AUTHORITY_SEED: &[u8] = b"__event_authority";

/// The bump of [`AUTHORITY`], the canonical one under [`crate::ID`]. It changes with the
/// program's address; a test checks it.
pub const AUTHORITY_BUMP: u8 = 255;

/// The event authority: the program address that signs every event. Nothing creates it.
pub const AUTHORITY: Pubkey =
    pinocchio_pubkey::derive_address_const(&[AUTHORITY_SEED], Some(AUTHORITY_BUMP), &crate::ID);

/// The event authority in an instruction that emits, second to last in its accounts.
pub const AUTHORITY_ACCOUNT: AccountSpec = AccountSpec::new(
    "event_authority",
    "the event authority, which signs the instruction's events",
)
.at(AUTHORITY);

/// This program in an instruction that emits, last in its accounts: its events call it.
pub const PROGRAM_ACCOUNT: AccountSpec = AccountSpec::new(
    "program",
    "this program, which the instruction's events call",
)
.at(crate::ID);

/// An event: a fixed layout that begins with a [`Header`].
pub trait Event: Pod {
    /// The event's name, which its discriminator is made from.
    const NAME: &'static str;
    /// The first eight bytes of sha256("event:" + [`Self::NAME`]), Anchor's rule. A test
    /// checks each against its name.
    const DISCRIMINATOR: [u8; 8];
    /// The version of the layout, raised by one with each field added at the end.
    const VERSION: u8;
}

/// What every event begins with.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Pod, Zeroable)]
#[repr(C)]
pub struct Header {
    /// [`Event::DISCRIMINATOR`] of the event.
    pub discriminator: [u8; 8],
    /// [`Event::VERSION`] of the event.
    pub version: u8,
    /// The Ballast account the event is about.
    pub account: Pubkey,
    /// The account's events so far, this one included: 1 for its first. There are no gaps,
    /// so a reader knows when it has missed one.
    pub seq: PodU64,
    /// The slot of the instruction.
    pub slot: PodU64,
    /// The Unix time the instruction's rules used.
    pub unix_timestamp: PodI64,
}

impl Header {
    /// The header of an event `E` about `account`, its `seq`-th, emitted at `now`.
    #[must_use]
    pub fn of<E: Event>(account: &Pubkey, seq: u64, now: Now) -> Self {
        Self {
            discriminator: E::DISCRIMINATOR,
            version: E::VERSION,
            account: *account,
            seq: seq.into(),
            slot: now.slot.into(),
            unix_timestamp: now.unix_timestamp.into(),
        }
    }
}

/// How an account's settings changed. The values are stable: new ones are appended, and none
/// is reused.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[repr(u8)]
pub enum SettingsChange {
    /// The account was created with these settings.
    Created = 1,
    /// The owner sent settings that do not increase risk. They are in force at once, and any
    /// pending change is cleared.
    Applied = 2,
    /// The owner sent riskier settings. They wait for the delay.
    Scheduled = 3,
    /// Pending settings were put in force after their delay.
    AppliedAfterDelay = 4,
}

/// An account's settings changed, or will once their delay has passed.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Pod, Zeroable)]
#[repr(C)]
pub struct SettingsChanged {
    /// The header.
    pub header: Header,
    /// [`SettingsChange`].
    pub change: u8,
    /// From when the settings may be in force: the event's own time for
    /// [`SettingsChange::Created`] and [`SettingsChange::Applied`], the end of the delay for
    /// [`SettingsChange::Scheduled`] and [`SettingsChange::AppliedAfterDelay`].
    pub effective_at: PodI64,
    /// The settings, as the account stores them.
    pub settings: SettingsData,
}

impl Event for SettingsChanged {
    const NAME: &'static str = "SettingsChanged";
    const DISCRIMINATOR: [u8; 8] = [0xF9, 0xCF, 0xA3, 0x02, 0x75, 0x6F, 0x1D, 0xD6];
    const VERSION: u8 = 1;
}

impl SettingsChanged {
    /// The `seq`-th event of `account`, at `now`: `settings` changed as `change` says, in force
    /// from `effective_at`.
    #[must_use]
    pub fn new(
        account: &Pubkey,
        seq: u64,
        now: Now,
        change: SettingsChange,
        effective_at: i64,
        settings: SettingsData,
    ) -> Self {
        Self {
            header: Header::of::<Self>(account, seq, now),
            change: change as u8,
            effective_at: effective_at.into(),
            settings,
        }
    }
}

/// A venue was opened in the account's slot for its role, or its account was created again.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Pod, Zeroable)]
#[repr(C)]
pub struct VenueOpened {
    /// The header.
    pub header: Header,
    /// [`VenueKind`].
    pub venue: u8,
    /// 1 if the venue was open already and this created its account again: Kamino's
    /// obligation, after klend closed it. 0 when the venue is opened.
    pub reopened: u8,
}

impl Event for VenueOpened {
    const NAME: &'static str = "VenueOpened";
    const DISCRIMINATOR: [u8; 8] = [0x86, 0x1D, 0x6B, 0x5F, 0x3C, 0xFE, 0x09, 0xC8];
    const VERSION: u8 = 1;
}

impl VenueOpened {
    /// The `seq`-th event of `account`, at `now`: `venue` opened, or reopened.
    #[must_use]
    pub fn new(account: &Pubkey, seq: u64, now: Now, venue: VenueKind, reopened: bool) -> Self {
        Self {
            header: Header::of::<Self>(account, seq, now),
            venue: venue as u8,
            reopened: u8::from(reopened),
        }
    }
}

/// Which health an event carries. The values are stable: new ones are appended, and none is
/// reused.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[repr(u8)]
pub enum HealthKind {
    /// No health: the instruction only takes risk away, or leaves nothing at the venue to be
    /// at risk.
    None = 0,
    /// The lending venue's, read after the action for the lending envelope.
    Lending = 1,
    /// The trading venue's, read after the action for the trading envelope.
    Trading = 2,
}

/// A lending venue's health in micro-dollars, as `ballast-math`'s [`LendingHealth`] holds it.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Pod, Zeroable)]
#[repr(C)]
pub struct LendingHealthData {
    /// The collateral's value.
    pub collateral: PodI64,
    /// The debt's value, adjusted by the venue's borrow factor.
    pub debt: PodI64,
    /// The debt the venue lets the account borrow up to.
    pub allowed_debt: PodI64,
    /// The debt at which the venue liquidates.
    pub liquidation_debt: PodI64,
}

impl From<&LendingHealth> for LendingHealthData {
    fn from(health: &LendingHealth) -> Self {
        Self {
            collateral: micros(health.collateral()),
            debt: micros(health.debt()),
            allowed_debt: micros(health.allowed_debt()),
            liquidation_debt: micros(health.liquidation_debt()),
        }
    }
}

/// A trading venue's health in micro-dollars, as `ballast-math`'s [`TradingHealth`] holds it.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Pod, Zeroable)]
#[repr(C)]
pub struct TradingHealthData {
    /// The account's equity, which the venue weighs against its margin requirements.
    pub equity: PodI64,
    /// The maintenance margin: below it, the venue liquidates.
    pub maintenance: PodI64,
    /// The initial margin: what opening positions requires.
    pub initial: PodI64,
    /// The positions' value at the mark price, each taken positive.
    pub notional: PodI64,
    /// What the venue lets the account withdraw now.
    pub withdrawable: PodI64,
}

impl From<&TradingHealth> for TradingHealthData {
    fn from(health: &TradingHealth) -> Self {
        Self {
            equity: micros(health.equity()),
            maintenance: micros(health.maintenance()),
            initial: micros(health.initial()),
            notional: micros(health.notional()),
            withdrawable: micros(health.withdrawable()),
        }
    }
}

fn micros(value: Usd) -> PodI64 {
    value.micros().into()
}

/// The health an instruction read for its check (ADR 0008), if it read one. Owner events
/// carry no health from before the action.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Pod, Zeroable)]
#[repr(C)]
pub struct Health {
    /// [`HealthKind`]: which of the two fields holds the health. The other is zero, and both
    /// are for [`HealthKind::None`].
    pub kind: u8,
    /// The lending venue's health in micro-dollars, for [`HealthKind::Lending`].
    pub lending: LendingHealthData,
    /// The trading venue's health in micro-dollars, for [`HealthKind::Trading`].
    pub trading: TradingHealthData,
}

impl Health {
    /// No health read.
    pub const NONE: Self = Self {
        kind: HealthKind::None as u8,
        lending: LendingHealthData {
            collateral: PodI64::ZERO,
            debt: PodI64::ZERO,
            allowed_debt: PodI64::ZERO,
            liquidation_debt: PodI64::ZERO,
        },
        trading: TradingHealthData {
            equity: PodI64::ZERO,
            maintenance: PodI64::ZERO,
            initial: PodI64::ZERO,
            notional: PodI64::ZERO,
            withdrawable: PodI64::ZERO,
        },
    };

    /// The lending venue's health.
    #[must_use]
    pub fn lending(health: &LendingHealth) -> Self {
        Self {
            kind: HealthKind::Lending as u8,
            lending: health.into(),
            ..Self::NONE
        }
    }

    /// The trading venue's health.
    #[must_use]
    pub fn trading(health: &TradingHealth) -> Self {
        Self {
            kind: HealthKind::Trading as u8,
            trading: health.into(),
            ..Self::NONE
        }
    }
}

/// What moved funds. The values are stable: new ones are appended, and none is reused.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[repr(u8)]
pub enum FundsOperation {
    /// The account's collateral token went to the lending venue.
    DepositCollateral = 1,
    /// Collateral came back from the lending venue.
    WithdrawCollateral = 2,
    /// The lending venue lent the account its debt token.
    Borrow = 3,
    /// The account paid debt back.
    Repay = 4,
    /// The account's USDC went to the trading venue as margin.
    DepositMargin = 5,
    /// Margin came back from the trading venue, or was requested back.
    WithdrawMargin = 6,
    /// A queued margin withdrawal, paid since, was turned back into USDC.
    ClaimMargin = 7,
    /// Tokens went from the account to the owner's wallet.
    WithdrawTokens = 8,
    /// A token account of the account was closed, its rent sent to the owner.
    CloseTokenAccount = 9,
    /// Lamports above the account's rent went to the owner.
    WithdrawLamports = 10,
}

/// Funds moved between the account and a venue, or from the account to its owner.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Pod, Zeroable)]
#[repr(C)]
pub struct FundsMoved {
    /// The header.
    pub header: Header,
    /// [`FundsOperation`].
    pub operation: u8,
    /// The mint of the tokens that moved: for [`FundsOperation::CloseTokenAccount`], the
    /// closed account's; for [`FundsOperation::WithdrawLamports`], all zero.
    pub mint: Pubkey,
    /// What moved, in base units of `mint`, as the account's balance changed. Lamports for
    /// [`FundsOperation::CloseTokenAccount`] and [`FundsOperation::WithdrawLamports`]; for a
    /// queued withdrawal, the amount requested.
    pub amount: PodU64,
    /// 1 if the venue queued the withdrawal: nothing has moved yet, and a permissionless crank
    /// pays it later. 0 otherwise.
    pub queued: u8,
    /// The health the instruction read for its check.
    pub health: Health,
}

impl Event for FundsMoved {
    const NAME: &'static str = "FundsMoved";
    const DISCRIMINATOR: [u8; 8] = [0x2D, 0xD5, 0x8E, 0x1B, 0xE9, 0x4C, 0xD2, 0x08];
    const VERSION: u8 = 1;
}

/// What a [`FundsMoved`] event records, besides its header.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Moved {
    /// What moved the funds.
    pub operation: FundsOperation,
    /// [`FundsMoved::mint`].
    pub mint: Pubkey,
    /// [`FundsMoved::amount`].
    pub amount: u64,
    /// [`FundsMoved::queued`].
    pub queued: bool,
    /// [`FundsMoved::health`].
    pub health: Health,
}

impl FundsMoved {
    /// The `seq`-th event of `account`, at `now`: what `moved` records.
    #[must_use]
    pub fn new(account: &Pubkey, seq: u64, now: Now, moved: &Moved) -> Self {
        Self {
            header: Header::of::<Self>(account, seq, now),
            operation: moved.operation as u8,
            mint: moved.mint,
            amount: moved.amount.into(),
            queued: u8::from(moved.queued),
            health: moved.health,
        }
    }
}

/// What an order instruction did. The values are stable: new ones are appended, and none is
/// reused.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[repr(u8)]
pub enum OrderAction {
    /// An order was sent.
    Placed = 1,
    /// A reduce-only order was sent.
    Reduced = 2,
    /// The account's resting orders on the market were cancelled.
    Cancelled = 3,
}

/// An order was sent to the trading venue, or the account's orders on a market cancelled.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Pod, Zeroable)]
#[repr(C)]
pub struct OrderSent {
    /// The header.
    pub header: Header,
    /// [`OrderAction`].
    pub action: u8,
    /// The market's asset, as the trading venue numbers it.
    pub asset_id: PodU32,
    /// [`crate::venues::trading::OrderSide`]: 0 buy, 1 sell; 0 for a cancellation.
    pub side: u8,
    /// The order's size in the market's base lots; 0 for a cancellation.
    pub base_lots: PodU64,
    /// The worst price the order may fill at, in the market's ticks; 0 for a cancellation.
    pub price_limit: PodU64,
    /// The health the instruction read for its check after an order that may add to a
    /// position; none after a reduce-only order or a cancellation.
    pub health: Health,
}

impl Event for OrderSent {
    const NAME: &'static str = "OrderSent";
    const DISCRIMINATOR: [u8; 8] = [0x45, 0x91, 0x3E, 0xF3, 0xD0, 0x88, 0x5A, 0xF0];
    const VERSION: u8 = 1;
}

/// An order an [`OrderSent`] event records: its side, size and price limit.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Order {
    /// 0 buy, 1 sell.
    pub side: u8,
    /// The size in base lots.
    pub base_lots: u64,
    /// The worst price, in ticks.
    pub price_limit: u64,
}

impl Order {
    /// No order: what a cancellation records.
    pub const NONE: Self = Self {
        side: 0,
        base_lots: 0,
        price_limit: 0,
    };
}

impl OrderSent {
    /// The `seq`-th event of `account`, at `now`: `action` on the market of `asset_id`, with
    /// `order`, and `health` read for the check.
    #[must_use]
    pub fn new(
        account: &Pubkey,
        seq: u64,
        now: Now,
        action: OrderAction,
        asset_id: u32,
        order: Order,
        health: Health,
    ) -> Self {
        Self {
            header: Header::of::<Self>(account, seq, now),
            action: action as u8,
            asset_id: asset_id.into(),
            side: order.side,
            base_lots: order.base_lots.into(),
            price_limit: order.price_limit.into(),
            health,
        }
    }
}

/// Both venues' health as an autopilot decision reads it (ADR 0009): in base units of USDC,
/// the unit the rule ran in, not the micro-dollars of the owner's events. Lending reads as
/// all zero where liquidators could not act on its prices, and its allowed debt is no more
/// than the venue would really lend.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Pod, Zeroable)]
#[repr(C)]
pub struct DecisionHealth {
    /// The lending venue's.
    pub lending: LendingHealthData,
    /// The trading venue's, the withdrawals in its queue counted as paid.
    pub trading: TradingHealthData,
}

impl DecisionHealth {
    /// `lending` and `trading`, as the decision read them.
    #[must_use]
    pub fn new(lending: &LendingHealth, trading: &TradingHealth) -> Self {
        Self {
            lending: lending.into(),
            trading: trading.into(),
        }
    }
}

/// The autopilot ran a remedy on the account (ADR 0009). With the settings in force, `before`
/// gives `decide()` the action that ran.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Pod, Zeroable)]
#[repr(C)]
pub struct Protected {
    /// The header.
    pub header: Header,
    /// The tag of the remedy's instruction, from `top_up_trading` to `reduce_trading`.
    pub remedy: u8,
    /// Who called the remedy: anyone may.
    pub caller: Pubkey,
    /// The amount in base units of USDC: deposited for a top-up, repaid for a withdrawal the
    /// trading venue paid at once, requested for one it queued; zero for a reduction.
    pub amount: PodU64,
    /// The share of each position a reduction closed, in basis points; zero for the others.
    pub fraction_bps: PodU32,
    /// 1 if the trading venue queued the withdrawal: nothing is repaid yet, and
    /// `finish_withdrawal` repays once the venue pays. 0 otherwise.
    pub queued: u8,
    /// Both venues' health as the decision read it, in base units of USDC.
    pub before: DecisionHealth,
    /// Both venues' health after the action, read the same way, in base units of USDC. A venue
    /// the action did not touch is not read again: its health after is its health before.
    pub after: DecisionHealth,
}

impl Event for Protected {
    const NAME: &'static str = "Protected";
    const DISCRIMINATOR: [u8; 8] = [0xB4, 0x54, 0x31, 0x14, 0xD4, 0xC9, 0xCF, 0x5A];
    const VERSION: u8 = 1;
}

/// What a [`Protected`] event records, besides its header.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Protection {
    /// [`Protected::remedy`].
    pub remedy: u8,
    /// [`Protected::caller`].
    pub caller: Pubkey,
    /// [`Protected::amount`].
    pub amount: u64,
    /// [`Protected::fraction_bps`].
    pub fraction_bps: u32,
    /// [`Protected::queued`].
    pub queued: bool,
    /// [`Protected::before`].
    pub before: DecisionHealth,
    /// [`Protected::after`].
    pub after: DecisionHealth,
}

impl Protected {
    /// The `seq`-th event of `account`, at `now`: what `protection` records.
    #[must_use]
    pub fn new(account: &Pubkey, seq: u64, now: Now, protection: &Protection) -> Self {
        Self {
            header: Header::of::<Self>(account, seq, now),
            remedy: protection.remedy,
            caller: protection.caller,
            amount: protection.amount.into(),
            fraction_bps: protection.fraction_bps.into(),
            queued: u8::from(protection.queued),
            before: protection.before,
            after: protection.after,
        }
    }
}

/// `finish_withdrawal` cleared the autopilot's withdrawal (ADR 0009): its payout found and
/// repaid, or not found within the window.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Pod, Zeroable)]
#[repr(C)]
pub struct WithdrawalFinished {
    /// The header.
    pub header: Header,
    /// Who called `finish_withdrawal`: anyone may.
    pub caller: Pubkey,
    /// The tag of the remedy that asked for the withdrawal.
    pub remedy: u8,
    /// The amount the remedy asked for, in base units of USDC.
    pub requested: PodU64,
    /// What was turned back into USDC: the amount requested, or zero when the window passed
    /// without the payout.
    pub unwrapped: PodU64,
    /// What repaid lending debt: no more than the debt, and zero on an obligation closed or
    /// without debt. The rest stays in the account.
    pub repaid: PodU64,
}

impl Event for WithdrawalFinished {
    const NAME: &'static str = "WithdrawalFinished";
    const DISCRIMINATOR: [u8; 8] = [0x1F, 0x99, 0x36, 0x28, 0x76, 0x3B, 0x51, 0x39];
    const VERSION: u8 = 1;
}

impl WithdrawalFinished {
    /// The `seq`-th event of `account`, at `now`: `caller` finished the withdrawal `remedy`
    /// asked for, of `requested`, turning `unwrapped` back into USDC and repaying `repaid`.
    #[must_use]
    pub fn new(
        account: &Pubkey,
        seq: u64,
        now: Now,
        caller: &Pubkey,
        remedy: u8,
        [requested, unwrapped, repaid]: [u64; 3],
    ) -> Self {
        Self {
            header: Header::of::<Self>(account, seq, now),
            caller: *caller,
            remedy,
            requested: requested.into(),
            unwrapped: unwrapped.into(),
            repaid: repaid.into(),
        }
    }
}

/// `finish_withdrawal` first missed the payout of the autopilot's withdrawal (ADR 0009): the
/// token account named did not hold it. Phoenix may have dropped the request, or paid it
/// into another account; the record may be cleared without it from `clearable_from`.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Pod, Zeroable)]
#[repr(C)]
pub struct WithdrawalUnpaid {
    /// The header.
    pub header: Header,
    /// Who called `finish_withdrawal`: anyone may.
    pub caller: Pubkey,
    /// The tag of the remedy that asked for the withdrawal.
    pub remedy: u8,
    /// The amount the remedy asked for, in base units of USDC.
    pub requested: PodU64,
    /// The slot from which `finish_withdrawal` may clear the record without the payout.
    pub clearable_from: PodU64,
}

impl Event for WithdrawalUnpaid {
    const NAME: &'static str = "WithdrawalUnpaid";
    const DISCRIMINATOR: [u8; 8] = [0x1F, 0xA5, 0x90, 0x1F, 0x35, 0x0B, 0x21, 0x1C];
    const VERSION: u8 = 1;
}

impl WithdrawalUnpaid {
    /// The `seq`-th event of `account`, at `now`: `caller` missed the payout of the withdrawal
    /// `remedy` asked for, of `requested`; the record may be cleared from `clearable_from`.
    #[must_use]
    pub fn new(
        account: &Pubkey,
        seq: u64,
        now: Now,
        caller: &Pubkey,
        remedy: u8,
        [requested, clearable_from]: [u64; 2],
    ) -> Self {
        Self {
            header: Header::of::<Self>(account, seq, now),
            caller: *caller,
            remedy,
            requested: requested.into(),
            clearable_from: clearable_from.into(),
        }
    }
}

/// Bytes of the longest event.
pub const MAX_EVENT_LEN: usize = size_of::<Protected>();

/// Bytes of the CPI data of the longest event: [`TAG`] and the event.
pub const MAX_DATA_LEN: usize = 8 + MAX_EVENT_LEN;

/// The CPI data that emits `event`, at the start of a buffer as long as the longest event's,
/// and its length.
#[must_use]
pub fn data<E: Event>(event: &E) -> ([u8; MAX_DATA_LEN], usize) {
    const {
        assert!(
            size_of::<E>() <= MAX_EVENT_LEN,
            "MAX_EVENT_LEN must be the size of the longest event"
        );
    }
    let mut data = [0; MAX_DATA_LEN];
    let len = buffer::write(&mut data, &[&TAG, bytemuck::bytes_of(event)]);
    (data, len)
}

#[cfg(test)]
mod tests {
    use core::mem::offset_of;

    use sha2::{Digest, Sha256};
    use solana_address::Address;

    use super::*;
    use crate::state::sample_settings as sample;

    fn sha256_prefix(text: &str) -> [u8; 8] {
        let hash = Sha256::digest(text.as_bytes());
        hash.get(..8)
            .and_then(|prefix| prefix.try_into().ok())
            .unwrap()
    }

    #[test]
    fn the_tag_is_anchors_event_tag_little_endian() {
        let mut hash = sha256_prefix("anchor:event");
        hash.reverse();
        assert_eq!(TAG, hash);
        assert!(crate::instruction::Tag::parse(&TAG).is_err());
    }

    fn discriminator_of<E: Event>() -> ([u8; 8], [u8; 8]) {
        (
            E::DISCRIMINATOR,
            sha256_prefix(&format!("event:{}", E::NAME)),
        )
    }

    #[test]
    fn discriminators_follow_anchors_rule() {
        for (ours, anchors) in [
            discriminator_of::<SettingsChanged>(),
            discriminator_of::<VenueOpened>(),
            discriminator_of::<FundsMoved>(),
            discriminator_of::<OrderSent>(),
            discriminator_of::<Protected>(),
            discriminator_of::<WithdrawalFinished>(),
            discriminator_of::<WithdrawalUnpaid>(),
        ] {
            assert_eq!(ours, anchors);
        }
    }

    #[test]
    fn the_authority_is_the_canonical_address_of_its_seed() {
        let (address, bump) =
            Address::find_program_address(&[AUTHORITY_SEED], &Address::new_from_array(crate::ID));
        assert_eq!(AUTHORITY, address.to_bytes());
        assert_eq!(AUTHORITY_BUMP, bump);
    }

    #[test]
    fn the_header_is_laid_out_as_documented() {
        // ADR 0005 and the readers depend on these offsets: change them only with new names.
        assert_eq!(offset_of!(Header, discriminator), 0);
        assert_eq!(offset_of!(Header, version), 8);
        assert_eq!(offset_of!(Header, account), 9);
        assert_eq!(offset_of!(Header, seq), 41);
        assert_eq!(offset_of!(Header, slot), 49);
        assert_eq!(offset_of!(Header, unix_timestamp), 57);
        assert_eq!(size_of::<Header>(), 65);
        assert_eq!(align_of::<Header>(), 1);
    }

    #[test]
    fn settings_changed_is_laid_out_as_documented() {
        assert_eq!(offset_of!(SettingsChanged, change), 65);
        assert_eq!(offset_of!(SettingsChanged, effective_at), 66);
        assert_eq!(offset_of!(SettingsChanged, settings), 74);
        assert_eq!(size_of::<SettingsChanged>(), 112);
        assert_eq!(align_of::<SettingsChanged>(), 1);
    }

    #[test]
    fn the_owner_events_are_laid_out_as_documented() {
        assert_eq!(offset_of!(VenueOpened, venue), 65);
        assert_eq!(offset_of!(VenueOpened, reopened), 66);
        assert_eq!(size_of::<VenueOpened>(), 67);

        assert_eq!(offset_of!(LendingHealthData, collateral), 0);
        assert_eq!(offset_of!(LendingHealthData, debt), 8);
        assert_eq!(offset_of!(LendingHealthData, allowed_debt), 16);
        assert_eq!(offset_of!(LendingHealthData, liquidation_debt), 24);
        assert_eq!(size_of::<LendingHealthData>(), 32);
        assert_eq!(offset_of!(TradingHealthData, equity), 0);
        assert_eq!(offset_of!(TradingHealthData, maintenance), 8);
        assert_eq!(offset_of!(TradingHealthData, initial), 16);
        assert_eq!(offset_of!(TradingHealthData, notional), 24);
        assert_eq!(offset_of!(TradingHealthData, withdrawable), 32);
        assert_eq!(size_of::<TradingHealthData>(), 40);
        assert_eq!(offset_of!(Health, kind), 0);
        assert_eq!(offset_of!(Health, lending), 1);
        assert_eq!(offset_of!(Health, trading), 33);
        assert_eq!(size_of::<Health>(), 73);

        assert_eq!(offset_of!(FundsMoved, operation), 65);
        assert_eq!(offset_of!(FundsMoved, mint), 66);
        assert_eq!(offset_of!(FundsMoved, amount), 98);
        assert_eq!(offset_of!(FundsMoved, queued), 106);
        assert_eq!(offset_of!(FundsMoved, health), 107);
        assert_eq!(size_of::<FundsMoved>(), 180);

        assert_eq!(offset_of!(OrderSent, action), 65);
        assert_eq!(offset_of!(OrderSent, asset_id), 66);
        assert_eq!(offset_of!(OrderSent, side), 70);
        assert_eq!(offset_of!(OrderSent, base_lots), 71);
        assert_eq!(offset_of!(OrderSent, price_limit), 79);
        assert_eq!(offset_of!(OrderSent, health), 87);
        assert_eq!(size_of::<OrderSent>(), 160);

        for align in [
            align_of::<VenueOpened>(),
            align_of::<Health>(),
            align_of::<FundsMoved>(),
            align_of::<OrderSent>(),
        ] {
            assert_eq!(align, 1);
        }
    }

    #[test]
    fn the_autopilot_events_are_laid_out_as_documented() {
        assert_eq!(offset_of!(DecisionHealth, lending), 0);
        assert_eq!(offset_of!(DecisionHealth, trading), 32);
        assert_eq!(size_of::<DecisionHealth>(), 72);

        assert_eq!(offset_of!(Protected, remedy), 65);
        assert_eq!(offset_of!(Protected, caller), 66);
        assert_eq!(offset_of!(Protected, amount), 98);
        assert_eq!(offset_of!(Protected, fraction_bps), 106);
        assert_eq!(offset_of!(Protected, queued), 110);
        assert_eq!(offset_of!(Protected, before), 111);
        assert_eq!(offset_of!(Protected, after), 183);
        assert_eq!(size_of::<Protected>(), 255);

        assert_eq!(offset_of!(WithdrawalFinished, caller), 65);
        assert_eq!(offset_of!(WithdrawalFinished, remedy), 97);
        assert_eq!(offset_of!(WithdrawalFinished, requested), 98);
        assert_eq!(offset_of!(WithdrawalFinished, unwrapped), 106);
        assert_eq!(offset_of!(WithdrawalFinished, repaid), 114);
        assert_eq!(size_of::<WithdrawalFinished>(), 122);

        assert_eq!(offset_of!(WithdrawalUnpaid, caller), 65);
        assert_eq!(offset_of!(WithdrawalUnpaid, remedy), 97);
        assert_eq!(offset_of!(WithdrawalUnpaid, requested), 98);
        assert_eq!(offset_of!(WithdrawalUnpaid, clearable_from), 106);
        assert_eq!(size_of::<WithdrawalUnpaid>(), 114);

        for align in [
            align_of::<DecisionHealth>(),
            align_of::<Protected>(),
            align_of::<WithdrawalFinished>(),
            align_of::<WithdrawalUnpaid>(),
        ] {
            assert_eq!(align, 1);
        }
    }

    #[test]
    fn the_autopilot_events_carry_their_header_and_fields() {
        let now = Now {
            slot: 7,
            unix_timestamp: 9,
        };
        let usd = Usd::from_micros;
        let before = DecisionHealth::new(
            &LendingHealth::new(usd(10), usd(4), usd(6), usd(8)).unwrap(),
            &TradingHealth::new(usd(-5), usd(2), usd(3), usd(40), usd(0)).unwrap(),
        );
        assert_eq!(
            [
                before.lending.collateral,
                before.lending.debt,
                before.trading.equity,
                before.trading.notional
            ]
            .map(PodI64::get),
            [10, 4, -5, 40]
        );
        let after = DecisionHealth {
            trading: TradingHealthData::zeroed(),
            ..before
        };
        let protected = Protected::new(
            &[1; 32],
            5,
            now,
            &Protection {
                remedy: 0x42,
                caller: [2; 32],
                amount: 25,
                fraction_bps: 0,
                queued: true,
                before,
                after,
            },
        );
        assert_eq!(protected.header, Header::of::<Protected>(&[1; 32], 5, now));
        assert_eq!((protected.remedy, protected.caller), (0x42, [2; 32]));
        assert_eq!(protected.amount.get(), 25);
        assert_eq!((protected.fraction_bps.get(), protected.queued), (0, 1));
        assert_eq!((protected.before, protected.after), (before, after));

        let finished = WithdrawalFinished::new(&[1; 32], 6, now, &[3; 32], 0x43, [25, 25, 20]);
        assert_eq!(
            finished.header,
            Header::of::<WithdrawalFinished>(&[1; 32], 6, now)
        );
        assert_eq!((finished.caller, finished.remedy), ([3; 32], 0x43));
        assert_eq!(
            [finished.requested, finished.unwrapped, finished.repaid].map(PodU64::get),
            [25, 25, 20]
        );

        let unpaid = WithdrawalUnpaid::new(&[1; 32], 7, now, &[4; 32], 0x42, [25, 157]);
        assert_eq!(
            unpaid.header,
            Header::of::<WithdrawalUnpaid>(&[1; 32], 7, now)
        );
        assert_eq!((unpaid.caller, unpaid.remedy), ([4; 32], 0x42));
        assert_eq!(
            [unpaid.requested, unpaid.clearable_from].map(PodU64::get),
            [25, 157]
        );
    }

    #[test]
    fn the_longest_event_sets_the_buffer() {
        let longest = [
            size_of::<SettingsChanged>(),
            size_of::<VenueOpened>(),
            size_of::<FundsMoved>(),
            size_of::<OrderSent>(),
            size_of::<Protected>(),
            size_of::<WithdrawalFinished>(),
            size_of::<WithdrawalUnpaid>(),
        ]
        .into_iter()
        .max();
        assert_eq!(longest, Some(MAX_EVENT_LEN));
    }

    #[test]
    fn owner_event_values_never_change() {
        // Readers store these values: add, never edit.
        for (kind, value) in [
            (HealthKind::None, 0),
            (HealthKind::Lending, 1),
            (HealthKind::Trading, 2),
        ] {
            assert_eq!(kind as u8, value);
        }
        let operations = [
            (FundsOperation::DepositCollateral, 1),
            (FundsOperation::WithdrawCollateral, 2),
            (FundsOperation::Borrow, 3),
            (FundsOperation::Repay, 4),
            (FundsOperation::DepositMargin, 5),
            (FundsOperation::WithdrawMargin, 6),
            (FundsOperation::ClaimMargin, 7),
            (FundsOperation::WithdrawTokens, 8),
            (FundsOperation::CloseTokenAccount, 9),
            (FundsOperation::WithdrawLamports, 10),
        ];
        for (operation, value) in operations {
            assert_eq!(operation as u8, value);
        }
        for (action, value) in [
            (OrderAction::Placed, 1),
            (OrderAction::Reduced, 2),
            (OrderAction::Cancelled, 3),
        ] {
            assert_eq!(action as u8, value);
        }
    }

    #[test]
    fn health_is_carried_in_micro_dollars_in_the_field_of_its_kind() {
        let usd = Usd::from_micros;
        let lending = LendingHealth::new(usd(10), usd(4), usd(6), usd(8)).unwrap();
        let health = Health::lending(&lending);
        assert_eq!(health.kind, HealthKind::Lending as u8);
        assert_eq!(
            [
                health.lending.collateral,
                health.lending.debt,
                health.lending.allowed_debt,
                health.lending.liquidation_debt
            ]
            .map(PodI64::get),
            [10, 4, 6, 8]
        );
        assert_eq!(health.trading, Health::NONE.trading);

        let trading = TradingHealth::new(usd(-5), usd(2), usd(3), usd(40), usd(0)).unwrap();
        let health = Health::trading(&trading);
        assert_eq!(health.kind, HealthKind::Trading as u8);
        assert_eq!(
            [
                health.trading.equity,
                health.trading.maintenance,
                health.trading.initial,
                health.trading.notional,
                health.trading.withdrawable
            ]
            .map(PodI64::get),
            [-5, 2, 3, 40, 0]
        );
        assert_eq!(health.lending, Health::NONE.lending);
        assert_eq!(Health::NONE, Health::zeroed());
    }

    #[test]
    fn owner_events_carry_their_header_and_fields() {
        let now = Now {
            slot: 7,
            unix_timestamp: 9,
        };
        let opened = VenueOpened::new(&[1; 32], 2, now, VenueKind::Phoenix, true);
        assert_eq!(opened.header, Header::of::<VenueOpened>(&[1; 32], 2, now));
        assert_eq!((opened.venue, opened.reopened), (2, 1));

        let moved = FundsMoved::new(
            &[1; 32],
            3,
            now,
            &Moved {
                operation: FundsOperation::WithdrawMargin,
                mint: [5; 32],
                amount: 77,
                queued: true,
                health: Health::NONE,
            },
        );
        assert_eq!(moved.header, Header::of::<FundsMoved>(&[1; 32], 3, now));
        assert_eq!(moved.operation, 6);
        assert_eq!(moved.mint, [5; 32]);
        assert_eq!(moved.amount.get(), 77);
        assert_eq!(moved.queued, 1);

        let order = Order {
            side: 1,
            base_lots: 11,
            price_limit: 12,
        };
        let sent = OrderSent::new(
            &[1; 32],
            4,
            now,
            OrderAction::Reduced,
            3,
            order,
            Health::NONE,
        );
        assert_eq!(sent.header, Header::of::<OrderSent>(&[1; 32], 4, now));
        assert_eq!(sent.action, 2);
        assert_eq!(sent.asset_id.get(), 3);
        assert_eq!(
            (sent.side, sent.base_lots.get(), sent.price_limit.get()),
            (1, 11, 12)
        );
    }

    #[test]
    fn settings_change_values_never_change() {
        let expected = [
            (SettingsChange::Created, 1),
            (SettingsChange::Applied, 2),
            (SettingsChange::Scheduled, 3),
            (SettingsChange::AppliedAfterDelay, 4),
        ];
        for (change, value) in expected {
            assert_eq!(change as u8, value);
        }
    }

    #[test]
    fn an_event_carries_its_header_and_fields() {
        let settings = SettingsData::from(&sample());
        let now = Now {
            slot: 7,
            unix_timestamp: -3,
        };
        let event = SettingsChanged::new(
            &[9; 32],
            42,
            now,
            SettingsChange::Scheduled,
            3_600,
            settings,
        );
        assert_eq!(event.header.discriminator, SettingsChanged::DISCRIMINATOR);
        assert_eq!(event.header.version, 1);
        assert_eq!(event.header.account, [9; 32]);
        assert_eq!(event.header.seq.get(), 42);
        assert_eq!(event.header.slot.get(), 7);
        assert_eq!(event.header.unix_timestamp.get(), -3);
        assert_eq!(event.change, 3);
        assert_eq!(event.effective_at.get(), 3_600);
        assert_eq!(event.settings, settings);
    }

    #[test]
    fn the_cpi_data_is_the_tag_and_the_event() {
        let event = SettingsChanged::new(
            &[9; 32],
            1,
            Now {
                slot: 1,
                unix_timestamp: 1,
            },
            SettingsChange::Created,
            1,
            SettingsData::from(&sample()),
        );
        let (data, len) = data(&event);
        assert_eq!(len, 8 + size_of::<SettingsChanged>());
        assert_eq!(data.get(..8), Some(TAG.as_slice()));
        assert_eq!(data.get(8..len), Some(bytemuck::bytes_of(&event)));
        assert!(data.iter().skip(len).all(|&byte| byte == 0));
    }
}
