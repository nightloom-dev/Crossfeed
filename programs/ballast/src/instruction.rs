//! What a client needs to call an instruction: its tag and its accounts.
//!
//! Instruction data: the first byte names the instruction, the rest are its arguments.
//! Tags are stable: a tag is never reused or renumbered, even after its instruction is removed.
//! Owner instructions take tags from `0x00..=0x3F`, permissionless ones from `0x40..=0x7F`.
//!
//! Each instruction lists its accounts as [`AccountSpec`]s, `ACCOUNTS` in its own module under
//! [`crate::instructions`], next to its arguments. Clients build the list from them, and the
//! references and vectors are generated from them. Host tests check that every instruction
//! refuses an account that breaks its entry.

use pinocchio::pubkey::Pubkey;

use crate::error::BallastError;
use crate::instructions::{
    apply_settings, borrow, cancel_orders, claim_margin, close_token_account, create_account,
    deposit_collateral, deposit_margin, finish_withdrawal, open_kamino, open_phoenix, place_order,
    reduce_position, reduce_trading, repay, repay_lending, return_excess, top_up_trading,
    update_settings, withdraw_collateral, withdraw_lamports, withdraw_margin, withdraw_tokens,
};

/// An account an instruction takes, at its place in the instruction's list.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct AccountSpec {
    /// Its name in clients, references and vectors.
    pub name: &'static str,
    /// What it is.
    pub description: &'static str,
    /// Whether it must sign.
    pub signer: bool,
    /// Whether it must be passed writable.
    pub writable: bool,
    /// The one address it may have, if there is one: a program or a sysvar the instruction
    /// passes on, an exchange account a venue keeps at a fixed address, or the event authority.
    pub address: Option<Pubkey>,
    /// Whether only the venue checks the account's address. Ballast passes it on as given, and
    /// the venue's program refuses the call unless it is the account the venue derives or
    /// records for its place: a market's authority, an oracle, an account the venue creates.
    /// Host tests, where the venue does not run, cannot see a wrong one refused.
    pub checked_by_venue: bool,
}

impl AccountSpec {
    /// An account passed read-only that does not sign, at an address the instruction checks
    /// by other means.
    #[must_use]
    pub const fn new(name: &'static str, description: &'static str) -> Self {
        Self {
            name,
            description,
            signer: false,
            writable: false,
            address: None,
            checked_by_venue: false,
        }
    }

    /// The same account, signing.
    #[must_use]
    pub const fn signer(self) -> Self {
        Self {
            signer: true,
            ..self
        }
    }

    /// The same account, writable.
    #[must_use]
    pub const fn writable(self) -> Self {
        Self {
            writable: true,
            ..self
        }
    }

    /// The same account, at `address` only.
    #[must_use]
    pub const fn at(self, address: Pubkey) -> Self {
        Self {
            address: Some(address),
            ..self
        }
    }

    /// The same account, its address checked by the venue only.
    #[must_use]
    pub const fn checked_by_venue(self) -> Self {
        Self {
            checked_by_venue: true,
            ..self
        }
    }
}

/// An empty entry, overwritten before a list built here is used.
const UNSET: AccountSpec = AccountSpec::new("", "");

/// The accounts of `groups`, one group after another: an instruction's list made of the
/// groups of its venue (`ADR 0008`).
///
/// # Panics
/// While compiling, if `N` is not the number of accounts in `groups`.
#[must_use]
#[allow(
    clippy::indexing_slicing,
    clippy::arithmetic_side_effects,
    reason = "evaluated while compiling: an index out of range fails the build"
)]
pub const fn concat<const N: usize>(groups: &[&[AccountSpec]]) -> [AccountSpec; N] {
    let mut list = [UNSET; N];
    let mut len = 0;
    let mut group = 0;
    while group < groups.len() {
        let mut index = 0;
        while index < groups[group].len() {
            assert!(len < N, "more accounts than N");
            list[len] = groups[group][index];
            len += 1;
            index += 1;
        }
        group += 1;
    }
    assert!(len == N, "fewer accounts than N");
    list
}

/// The accounts of `groups`, each named once, in the order they first appear: an
/// instruction's list made of venue groups that share accounts. An account the groups share
/// is the same account in each, under the same name; it must be writable if any group
/// changes it.
///
/// # Panics
/// While compiling, if `N` is not the number of names in `groups`, or if two groups give one
/// name different addresses, signers or checks.
#[must_use]
#[allow(
    clippy::indexing_slicing,
    clippy::arithmetic_side_effects,
    reason = "evaluated while compiling: an index out of range fails the build"
)]
pub const fn merge<const N: usize>(groups: &[&[AccountSpec]]) -> [AccountSpec; N] {
    let mut list = [UNSET; N];
    let mut len = 0;
    let mut group = 0;
    while group < groups.len() {
        let mut index = 0;
        while index < groups[group].len() {
            let spec = groups[group][index];
            if let Some(at) = find(&list, len, spec.name) {
                let first = list[at];
                assert!(
                    same_address(first.address, spec.address)
                        && first.signer == spec.signer
                        && first.checked_by_venue == spec.checked_by_venue,
                    "an account shared by two groups must be the same in both"
                );
                list[at].writable = first.writable || spec.writable;
            } else {
                assert!(len < N, "more accounts than N");
                list[len] = spec;
                len += 1;
            }
            index += 1;
        }
        group += 1;
    }
    assert!(len == N, "fewer accounts than N");
    list
}

/// Where each account of `group` is in `list`, by name: how an instruction finds a venue
/// group's accounts in its merged list ([`merge`]).
///
/// # Panics
/// While compiling, if an account of `group` is not in `list`.
#[must_use]
#[allow(
    clippy::indexing_slicing,
    clippy::arithmetic_side_effects,
    reason = "evaluated while compiling: an index out of range fails the build"
)]
pub const fn places<const M: usize>(list: &[AccountSpec], group: &[AccountSpec; M]) -> [usize; M] {
    let mut places = [0; M];
    let mut index = 0;
    while index < M {
        let found = find(list, list.len(), group[index].name);
        assert!(
            found.is_some(),
            "an account of the group is not in the list"
        );
        if let Some(at) = found {
            places[index] = at;
        }
        index += 1;
    }
    places
}

/// `group` with its account named `name` replaced by `account`: a venue's group in an
/// instruction where one of its accounts is the same as another venue's under that venue's
/// name, so that [`merge`] lists it once. The group keeps its order, and its adapter finds the
/// account at the same place. Where the group takes the account at any address, `account` may
/// fix one: the other venue's group pins it, and the adapter still checks it as its own.
///
/// # Panics
/// While compiling, if no account of `group` is named `name`, or `account` differs from it in
/// anything but its name, its description, its writability and, where the group takes any
/// address, its address.
#[must_use]
#[allow(
    clippy::indexing_slicing,
    reason = "evaluated while compiling: an index out of range fails the build"
)]
pub const fn replaced<const M: usize>(
    group: &[AccountSpec; M],
    name: &str,
    account: AccountSpec,
) -> [AccountSpec; M] {
    let mut group = *group;
    let found = find(&group, M, name);
    assert!(found.is_some(), "no account of the group has the name");
    if let Some(at) = found {
        let old = group[at];
        assert!(
            (old.address.is_none() || same_address(old.address, account.address))
                && old.signer == account.signer
                && old.checked_by_venue == account.checked_by_venue,
            "a replaced account must be the same account"
        );
        group[at] = AccountSpec {
            writable: old.writable || account.writable,
            ..account
        };
    }
    group
}

/// Where `group` starts in `list`: its accounts must be there in a row and in order, so that
/// an instruction can pass them on as one slice.
///
/// # Panics
/// While compiling, if `group` is empty, an account of it is not in `list`, or its accounts
/// are not in a row there.
#[must_use]
#[allow(
    clippy::indexing_slicing,
    clippy::arithmetic_side_effects,
    reason = "evaluated while compiling: an index out of range fails the build"
)]
pub const fn in_a_row<const M: usize>(list: &[AccountSpec], group: &[AccountSpec; M]) -> usize {
    assert!(M > 0, "an empty group has no place");
    let places = places(list, group);
    let mut index = 1;
    while index < M {
        assert!(
            places[index] == places[0] + index,
            "the group's accounts are not in a row"
        );
        index += 1;
    }
    places[0]
}

/// The place of the account named `name` in `list`, if it is there.
#[must_use]
pub const fn place_of(list: &[AccountSpec], name: &str) -> Option<usize> {
    find(list, list.len(), name)
}

/// The place of the account named `name` among the first `len` of `list`.
#[allow(
    clippy::indexing_slicing,
    clippy::arithmetic_side_effects,
    reason = "evaluated while compiling: an index out of range fails the build"
)]
const fn find(list: &[AccountSpec], len: usize, name: &str) -> Option<usize> {
    let mut at = 0;
    while at < len {
        if same_bytes(list[at].name.as_bytes(), name.as_bytes()) {
            return Some(at);
        }
        at += 1;
    }
    None
}

const fn same_address(a: Option<Pubkey>, b: Option<Pubkey>) -> bool {
    match (a, b) {
        (None, None) => true,
        (Some(a), Some(b)) => same_bytes(&a, &b),
        _ => false,
    }
}

#[allow(
    clippy::indexing_slicing,
    clippy::arithmetic_side_effects,
    reason = "evaluated while compiling: an index out of range fails the build"
)]
const fn same_bytes(a: &[u8], b: &[u8]) -> bool {
    if a.len() != b.len() {
        return false;
    }
    let mut at = 0;
    while at < a.len() {
        if a[at] != b[at] {
            return false;
        }
        at += 1;
    }
    true
}

/// Which instruction to run.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[repr(u8)]
pub enum Tag {
    /// Owner: create a Ballast account ([`crate::instructions::create_account`]).
    CreateAccount = 0x00,
    /// Owner: open the lending venue on Kamino, or open it again after klend closed its
    /// obligation ([`crate::instructions::open_kamino`]).
    OpenKamino = 0x01,
    /// Owner: pin the trading venue on Phoenix ([`crate::instructions::open_phoenix`]).
    OpenPhoenix = 0x02,
    /// Owner: change the autopilot settings ([`crate::instructions::update_settings`]).
    UpdateSettings = 0x10,
    /// Owner: move collateral from the account to the lending venue
    /// ([`crate::instructions::deposit_collateral`]).
    DepositCollateral = 0x20,
    /// Owner: move collateral from the lending venue back to the account
    /// ([`crate::instructions::withdraw_collateral`]).
    WithdrawCollateral = 0x21,
    /// Owner: borrow from the lending venue into the account ([`crate::instructions::borrow`]).
    Borrow = 0x22,
    /// Owner: pay debt back to the lending venue from the account
    /// ([`crate::instructions::repay`]).
    Repay = 0x23,
    /// Owner: move USDC from the account to the trading venue, as margin
    /// ([`crate::instructions::deposit_margin`]).
    DepositMargin = 0x28,
    /// Owner: move margin from the trading venue back to the account, at once or queued
    /// ([`crate::instructions::withdraw_margin`]).
    WithdrawMargin = 0x29,
    /// Owner: turn what the trading venue paid since a queued withdrawal into the account's
    /// USDC ([`crate::instructions::claim_margin`]).
    ClaimMargin = 0x2A,
    /// Owner: send an order that may add to a position on the trading venue
    /// ([`crate::instructions::place_order`]).
    PlaceOrder = 0x2B,
    /// Owner: send a reduce-only order on the trading venue
    /// ([`crate::instructions::reduce_position`]).
    ReducePosition = 0x2C,
    /// Owner: cancel the account's resting orders on one market of the trading venue
    /// ([`crate::instructions::cancel_orders`]).
    CancelOrders = 0x2D,
    /// Owner: send tokens from one of the account's token accounts to the owner's
    /// ([`crate::instructions::withdraw_tokens`]).
    WithdrawTokens = 0x30,
    /// Owner: close one of the account's token accounts, its rent going to the owner
    /// ([`crate::instructions::close_token_account`]).
    CloseTokenAccount = 0x31,
    /// Owner: send the account's lamports above its rent-exempt minimum to the owner
    /// ([`crate::instructions::withdraw_lamports`]).
    WithdrawLamports = 0x32,
    /// Anyone: apply pending settings once their delay has passed
    /// ([`crate::instructions::apply_settings`]).
    ApplySettings = 0x40,
    /// Anyone, when the autopilot's rule says so: borrow on the lending venue and deposit it as
    /// trading margin ([`crate::instructions::top_up_trading`]).
    TopUpTrading = 0x41,
    /// Anyone, when the autopilot's rule says so: withdraw free trading margin and repay lending
    /// debt with it ([`crate::instructions::repay_lending`]).
    RepayLending = 0x42,
    /// Anyone, when the autopilot's rule says so: withdraw trading margin above the band's
    /// maximum and repay lending debt with it ([`crate::instructions::return_excess`]).
    ReturnExcess = 0x43,
    /// Anyone, when the autopilot's rule says so: close a share of every position on the
    /// trading venue ([`crate::instructions::reduce_trading`]).
    ReduceTrading = 0x44,
    /// Anyone, in every mode: repay lending debt with what the trading venue paid for a
    /// withdrawal a remedy asked for, or clear the record of a payout that never came
    /// ([`crate::instructions::finish_withdrawal`]).
    FinishWithdrawal = 0x45,
}

impl Tag {
    /// Every instruction, in tag order.
    pub const ALL: &[Self] = &[
        Self::CreateAccount,
        Self::OpenKamino,
        Self::OpenPhoenix,
        Self::UpdateSettings,
        Self::DepositCollateral,
        Self::WithdrawCollateral,
        Self::Borrow,
        Self::Repay,
        Self::DepositMargin,
        Self::WithdrawMargin,
        Self::ClaimMargin,
        Self::PlaceOrder,
        Self::ReducePosition,
        Self::CancelOrders,
        Self::WithdrawTokens,
        Self::CloseTokenAccount,
        Self::WithdrawLamports,
        Self::ApplySettings,
        Self::TopUpTrading,
        Self::RepayLending,
        Self::ReturnExcess,
        Self::ReduceTrading,
        Self::FinishWithdrawal,
    ];

    /// Splits instruction data into the instruction and its arguments.
    ///
    /// # Errors
    /// [`BallastError::UnknownInstruction`] if the data is empty or its first byte names no
    /// instruction.
    pub fn parse(data: &[u8]) -> Result<(Self, &[u8]), BallastError> {
        let (&tag, args) = data.split_first().ok_or(BallastError::UnknownInstruction)?;
        let tag = match tag {
            0x00 => Self::CreateAccount,
            0x01 => Self::OpenKamino,
            0x02 => Self::OpenPhoenix,
            0x10 => Self::UpdateSettings,
            0x20 => Self::DepositCollateral,
            0x21 => Self::WithdrawCollateral,
            0x22 => Self::Borrow,
            0x23 => Self::Repay,
            0x28 => Self::DepositMargin,
            0x29 => Self::WithdrawMargin,
            0x2A => Self::ClaimMargin,
            0x2B => Self::PlaceOrder,
            0x2C => Self::ReducePosition,
            0x2D => Self::CancelOrders,
            0x30 => Self::WithdrawTokens,
            0x31 => Self::CloseTokenAccount,
            0x32 => Self::WithdrawLamports,
            0x40 => Self::ApplySettings,
            0x41 => Self::TopUpTrading,
            0x42 => Self::RepayLending,
            0x43 => Self::ReturnExcess,
            0x44 => Self::ReduceTrading,
            0x45 => Self::FinishWithdrawal,
            _ => return Err(BallastError::UnknownInstruction),
        };
        Ok((tag, args))
    }

    /// Whether anyone may call the instruction, not only the owner.
    #[must_use]
    pub const fn is_permissionless(self) -> bool {
        self as u8 >= 0x40
    }

    /// The instruction's name in clients, references and vectors: the name of its module.
    #[must_use]
    pub const fn name(self) -> &'static str {
        match self {
            Self::CreateAccount => "create_account",
            Self::OpenKamino => "open_kamino",
            Self::OpenPhoenix => "open_phoenix",
            Self::UpdateSettings => "update_settings",
            Self::DepositCollateral => "deposit_collateral",
            Self::WithdrawCollateral => "withdraw_collateral",
            Self::Borrow => "borrow",
            Self::Repay => "repay",
            Self::DepositMargin => "deposit_margin",
            Self::WithdrawMargin => "withdraw_margin",
            Self::ClaimMargin => "claim_margin",
            Self::PlaceOrder => "place_order",
            Self::ReducePosition => "reduce_position",
            Self::CancelOrders => "cancel_orders",
            Self::WithdrawTokens => "withdraw_tokens",
            Self::CloseTokenAccount => "close_token_account",
            Self::WithdrawLamports => "withdraw_lamports",
            Self::ApplySettings => "apply_settings",
            Self::TopUpTrading => "top_up_trading",
            Self::RepayLending => "repay_lending",
            Self::ReturnExcess => "return_excess",
            Self::ReduceTrading => "reduce_trading",
            Self::FinishWithdrawal => "finish_withdrawal",
        }
    }

    /// The accounts the instruction takes, in order.
    #[must_use]
    pub const fn accounts(self) -> &'static [AccountSpec] {
        match self {
            Self::CreateAccount => &create_account::ACCOUNTS,
            Self::OpenKamino => &open_kamino::ACCOUNTS,
            Self::OpenPhoenix => &open_phoenix::ACCOUNTS,
            Self::UpdateSettings => &update_settings::ACCOUNTS,
            Self::DepositCollateral => &deposit_collateral::ACCOUNTS,
            Self::WithdrawCollateral => &withdraw_collateral::ACCOUNTS,
            Self::Borrow => &borrow::ACCOUNTS,
            Self::Repay => &repay::ACCOUNTS,
            Self::DepositMargin => &deposit_margin::ACCOUNTS,
            Self::WithdrawMargin => &withdraw_margin::ACCOUNTS,
            Self::ClaimMargin => &claim_margin::ACCOUNTS,
            Self::PlaceOrder => &place_order::ACCOUNTS,
            Self::ReducePosition => &reduce_position::ACCOUNTS,
            Self::CancelOrders => &cancel_orders::ACCOUNTS,
            Self::WithdrawTokens => &withdraw_tokens::ACCOUNTS,
            Self::CloseTokenAccount => &close_token_account::ACCOUNTS,
            Self::WithdrawLamports => &withdraw_lamports::ACCOUNTS,
            Self::ApplySettings => &apply_settings::ACCOUNTS,
            Self::TopUpTrading => &top_up_trading::ACCOUNTS,
            Self::RepayLending => &repay_lending::ACCOUNTS,
            Self::ReturnExcess => &return_excess::ACCOUNTS,
            Self::ReduceTrading => &reduce_trading::ACCOUNTS,
            Self::FinishWithdrawal => &finish_withdrawal::ACCOUNTS,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::events;

    #[test]
    fn tags_never_change() {
        // A changed line here breaks every client that encodes the old tag: add, never edit.
        let expected = [
            (Tag::CreateAccount, 0x00),
            (Tag::OpenKamino, 0x01),
            (Tag::OpenPhoenix, 0x02),
            (Tag::UpdateSettings, 0x10),
            (Tag::DepositCollateral, 0x20),
            (Tag::WithdrawCollateral, 0x21),
            (Tag::Borrow, 0x22),
            (Tag::Repay, 0x23),
            (Tag::DepositMargin, 0x28),
            (Tag::WithdrawMargin, 0x29),
            (Tag::ClaimMargin, 0x2A),
            (Tag::PlaceOrder, 0x2B),
            (Tag::ReducePosition, 0x2C),
            (Tag::CancelOrders, 0x2D),
            (Tag::WithdrawTokens, 0x30),
            (Tag::CloseTokenAccount, 0x31),
            (Tag::WithdrawLamports, 0x32),
            (Tag::ApplySettings, 0x40),
            (Tag::TopUpTrading, 0x41),
            (Tag::RepayLending, 0x42),
            (Tag::ReturnExcess, 0x43),
            (Tag::ReduceTrading, 0x44),
            (Tag::FinishWithdrawal, 0x45),
        ];
        assert_eq!(expected.map(|(tag, _)| tag).as_slice(), Tag::ALL);
        for (tag, byte) in expected {
            assert_eq!(tag as u8, byte);
            assert_eq!(Tag::parse(&[byte, 9]), Ok((tag, [9].as_slice())));
        }
    }

    #[test]
    fn owner_and_permissionless_tags_keep_to_their_ranges() {
        for &tag in Tag::ALL {
            let range = if tag.is_permissionless() {
                0x40..=0x7F
            } else {
                0x00..=0x3F
            };
            assert!(range.contains(&(tag as u8)), "{tag:?}");
        }
        assert!(!Tag::CreateAccount.is_permissionless());
        assert!(!Tag::UpdateSettings.is_permissionless());
        assert!(Tag::ApplySettings.is_permissionless());
        for tag in [
            Tag::TopUpTrading,
            Tag::RepayLending,
            Tag::ReturnExcess,
            Tag::ReduceTrading,
            Tag::FinishWithdrawal,
        ] {
            assert!(tag.is_permissionless(), "{tag:?}");
        }
    }

    #[test]
    fn names_are_unique_and_snake_case() {
        let mut names: Vec<&str> = Tag::ALL.iter().map(|tag| tag.name()).collect();
        for name in &names {
            assert!(
                name.bytes()
                    .all(|byte| byte.is_ascii_lowercase() || byte == b'_'),
                "{name}"
            );
        }
        names.sort_unstable();
        names.dedup();
        assert_eq!(names.len(), Tag::ALL.len());
    }

    #[test]
    fn account_names_are_unique_within_an_instruction() {
        for &tag in Tag::ALL {
            let mut names: Vec<&str> = tag.accounts().iter().map(|spec| spec.name).collect();
            names.sort_unstable();
            names.dedup();
            assert_eq!(names.len(), tag.accounts().len(), "{}", tag.name());
        }
    }

    #[test]
    fn the_event_accounts_come_last() {
        // ADR 0005: an instruction that emits takes the event authority and this program last.
        let event_accounts = [events::AUTHORITY_ACCOUNT, events::PROGRAM_ACCOUNT];
        for &tag in Tag::ALL {
            let accounts = tag.accounts();
            let emits = accounts.contains(&events::AUTHORITY_ACCOUNT)
                || accounts.contains(&events::PROGRAM_ACCOUNT);
            if emits {
                assert!(accounts.ends_with(&event_accounts), "{}", tag.name());
            }
        }
    }

    #[test]
    fn an_account_at_a_fixed_address_never_signs() {
        // Programs, sysvars, a venue's exchange accounts and the event authority: no
        // transaction can sign for them. A venue changes some of its exchange accounts, which
        // are passed writable then.
        for &tag in Tag::ALL {
            for spec in tag.accounts().iter().filter(|spec| spec.address.is_some()) {
                assert!(!spec.signer, "{} {}", tag.name(), spec.name);
            }
        }
    }

    #[test]
    fn only_the_venue_checks_no_account_at_a_fixed_address() {
        // An account at a fixed address is checked by Ballast; one the venue checks has none.
        for &tag in Tag::ALL {
            for spec in tag.accounts() {
                assert!(
                    !(spec.checked_by_venue && spec.address.is_some()),
                    "{} {}",
                    tag.name(),
                    spec.name
                );
            }
        }
    }

    const A: AccountSpec = AccountSpec::new("a", "first");
    const B: AccountSpec = AccountSpec::new("b", "second").writable();
    const C: AccountSpec = AccountSpec::new("c", "third").at([3; 32]);

    #[test]
    fn concat_lists_groups_one_after_another() {
        const LIST: [AccountSpec; 4] = concat(&[&[A, B], &[], &[C, A]]);
        assert_eq!(LIST, [A, B, C, A]);
    }

    #[test]
    fn merge_names_each_account_once_writable_if_any_group_changes_it() {
        const READ_B: AccountSpec = AccountSpec::new("b", "second, read");
        const LIST: [AccountSpec; 3] = merge(&[&[A, READ_B], &[C, B, A]]);
        assert_eq!(
            LIST,
            [
                A,
                AccountSpec {
                    writable: true,
                    ..READ_B
                },
                C
            ]
        );
        assert_eq!(places(&LIST, &[C, B, A]), [2, 1, 0]);
        assert_eq!(places(&LIST, &[A, READ_B]), [0, 1]);
    }

    #[test]
    fn a_replaced_account_takes_the_other_groups_name_at_its_own_place() {
        const SHARED: AccountSpec = AccountSpec::new("shared", "one account, two names");
        const GROUP: [AccountSpec; 2] = replaced(&[A, B], "b", SHARED);
        const LIST: [AccountSpec; 3] = merge(&[&[C, SHARED], &GROUP]);
        // The group keeps its order; the account stays writable, as the group changes it.
        assert_eq!(GROUP, [A, SHARED.writable()]);
        assert_eq!(places(&LIST, &GROUP), [2, 1]);
    }

    #[test]
    #[should_panic(expected = "no account of the group has the name")]
    fn only_an_account_of_the_group_is_replaced() {
        let _ = replaced(&[A, B], "c", C);
    }

    #[test]
    fn a_replaced_account_may_fix_an_address_the_group_leaves_open() {
        const GROUP: [AccountSpec; 2] = replaced(&[A, B], "b", C);
        assert_eq!(GROUP, [A, C.writable()]);
    }

    #[test]
    #[should_panic(expected = "a replaced account must be the same account")]
    fn a_replaced_account_keeps_its_address() {
        let _ = replaced(&[A, C], "c", AccountSpec::new("d", "elsewhere").at([4; 32]));
    }

    #[test]
    #[should_panic(expected = "a replaced account must be the same account")]
    fn a_replaced_account_keeps_its_pinned_address() {
        let _ = replaced(&[A, C], "c", AccountSpec::new("d", "anywhere"));
    }

    #[test]
    #[should_panic(expected = "a replaced account must be the same account")]
    fn a_replaced_account_keeps_its_signature() {
        let _ = replaced(&[A, B], "b", AccountSpec::new("d", "signing").signer());
    }

    #[test]
    fn a_group_in_a_row_starts_at_its_first_account() {
        assert_eq!(in_a_row(&[A, B, C], &[B, C]), 1);
        assert_eq!(in_a_row(&[A, B, C], &[A]), 0);
    }

    #[test]
    fn an_account_is_found_by_its_name() {
        assert_eq!(place_of(&[A, B, C], "c"), Some(2));
        assert_eq!(place_of(&[A, B], "c"), None);
    }

    #[test]
    #[should_panic(expected = "the group's accounts are not in a row")]
    fn a_group_out_of_order_is_not_in_a_row() {
        let _ = in_a_row(&[A, B, C], &[C, B]);
    }

    #[test]
    #[should_panic(expected = "the group's accounts are not in a row")]
    fn a_group_with_a_gap_is_not_in_a_row() {
        let _ = in_a_row(&[A, B, C], &[A, C]);
    }

    #[test]
    #[should_panic(expected = "fewer accounts than N")]
    fn concat_needs_every_place_filled() {
        let _: [AccountSpec; 3] = concat(&[&[A, B]]);
    }

    #[test]
    #[should_panic(expected = "more accounts than N")]
    fn concat_needs_room_for_every_account() {
        let _: [AccountSpec; 1] = concat(&[&[A, B]]);
    }

    #[test]
    #[should_panic(expected = "must be the same in both")]
    fn merge_refuses_one_name_at_two_addresses() {
        const OTHER_C: AccountSpec = AccountSpec::new("c", "third").at([4; 32]);
        let _: [AccountSpec; 1] = merge(&[&[C], &[OTHER_C]]);
    }

    #[test]
    #[should_panic(expected = "must be the same in both")]
    fn merge_refuses_one_name_signing_in_one_group_only() {
        let _: [AccountSpec; 1] = merge(&[&[A], &[A.signer()]]);
    }

    #[test]
    #[should_panic(expected = "fewer accounts than N")]
    fn merge_counts_shared_accounts_once() {
        let _: [AccountSpec; 2] = merge(&[&[A], &[A]]);
    }

    #[test]
    #[should_panic(expected = "not in the list")]
    fn places_needs_every_account_in_the_list() {
        let _ = places(&[A, B], &[C]);
    }

    #[test]
    fn unknown_or_missing_tags_are_refused() {
        assert_eq!(Tag::parse(&[]), Err(BallastError::UnknownInstruction));
        for byte in (0..=u8::MAX).filter(|byte| !Tag::ALL.iter().any(|&tag| tag as u8 == *byte)) {
            assert_eq!(
                Tag::parse(&[byte]),
                Err(BallastError::UnknownInstruction),
                "{byte:#x}"
            );
        }
    }
}
