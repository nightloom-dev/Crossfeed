//! The accounts of the Kamino calls, checked before any of them reaches klend.
//!
//! An instruction that calls klend takes the accounts in groups, each a fixed number of
//! accounts in a fixed order, documented on its type; `LEN` is each group's size, for splitting
//! the instruction's account list. Making a group checks it, and a value of the group is the
//! proof (ADR 0004): the calls in [`super::cpi`] take only checked groups.
//!
//! - [`Programs`]: every instruction that calls klend;
//! - [`Refresh`]: every operation on the obligation, which is refreshed before and after it;
//! - [`Collateral`]: a deposit or a withdrawal;
//! - [`Debt`]: a borrow or a repayment;
//! - [`Open`]: opening the venue.
//!
//! The Ballast account, as the obligation's owner ([`Owner`]), and the wallet that pays the
//! rent of what klend creates ([`Payer`]) are accounts the instruction has anyway, so they are
//! in no group.
//!
//! Checked here, because the PDA's signature goes with these accounts to klend and, through
//! klend, to SPL Token and Kamino Farms:
//! - every program and sysvar, by address;
//! - the market, the obligation and both reserves: owned by klend, and the ones the venue
//!   pinned (when it is opened, the JLP market's);
//! - each reserve's mints, vaults and farm: the ones the reserve records;
//! - the Ballast account's token accounts: SPL Token accounts of the reserve's mint, owned by
//!   the PDA;
//! - the writable flag of every account klend changes.
//!
//! Left to klend, which checks each in the same call and fails the call on a wrong one: the
//! market's authority (derived from the market), the oracles (compared with the reserve's
//! configuration at each refresh), the obligation's account in a farm (its farm and its
//! delegate), and the addresses of the accounts klend creates (derived from their seeds). None
//! of them can send the PDA's tokens elsewhere: klend moves them only between the PDA's token
//! account and the reserve's vaults, which are checked here.

use ballast_math::LendingHealth;
use pinocchio::account_info::AccountInfo;
use pinocchio::program_error::ProgramError;
use pinocchio::pubkey::Pubkey;

use super::cpi::PdaSeeds;
use super::obligation::{Obligation, Positions};
use super::reserve::Reserve;
use super::{
    FARMS_PROGRAM_ID, FarmKind, JLP_MARKET, JLP_RESERVE, KLEND_PROGRAM_ID, KaminoConfig,
    KaminoError, PriceChecks, SYSTEM_PROGRAM_ID, SYSVAR_INSTRUCTIONS_ID, SYSVAR_RENT_ID,
    TOKEN_PROGRAM_ID, USDC_RESERVE,
};
use crate::checked;
use crate::error::BallastError;

/// The discriminator klend writes at the start of a lending market:
/// `sha256("account:LendingMarket")[..8]`.
pub const LENDING_MARKET_DISCRIMINATOR: [u8; 8] = [0xf6, 0x72, 0x32, 0x62, 0x48, 0x9d, 0x1c, 0x78];

/// The size of an SPL Token account.
const TOKEN_ACCOUNT_LEN: usize = 165;
/// Where an SPL Token account records its mint.
const TOKEN_ACCOUNT_MINT: core::ops::Range<usize> = 0..32;
/// Where an SPL Token account records its owner.
const TOKEN_ACCOUNT_OWNER: core::ops::Range<usize> = 32..64;

/// One of the venue's two reserves.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Side {
    /// The reserve the collateral is deposited to (JLP).
    Collateral,
    /// The reserve the debt is borrowed from (USDC).
    Debt,
}

impl Side {
    /// The farm of the reserve that tracks this side's position: the collateral reserve's
    /// collateral farm, the debt reserve's debt farm.
    #[must_use]
    pub const fn farm_kind(self) -> FarmKind {
        match self {
            Self::Collateral => FarmKind::Collateral,
            Self::Debt => FarmKind::Debt,
        }
    }
}

/// The programs and the sysvar every instruction that calls klend takes.
///
/// klend must be among an instruction's accounts for the instruction to call it. SPL Token,
/// Kamino Farms and the instructions sysvar are accounts of klend's operations, and klend calls
/// SPL Token and Kamino Farms with the PDA's signature passed on.
///
/// Accounts, in order:
/// 0. klend;
/// 1. SPL Token;
/// 2. Kamino Farms;
/// 3. the instructions sysvar.
#[derive(Clone, Copy, Debug)]
pub struct Programs<'a> {
    pub(super) klend: &'a AccountInfo,
    pub(super) token: &'a AccountInfo,
    pub(super) farms: &'a AccountInfo,
    pub(super) instructions: &'a AccountInfo,
}

impl<'a> Programs<'a> {
    /// The number of accounts.
    pub const LEN: usize = 4;

    /// Checks the accounts.
    ///
    /// # Errors
    /// - [`BallastError::WrongAccountCount`] unless there are [`Self::LEN`] accounts;
    /// - [`KaminoError::WrongProgram`] if an account is not the one its place takes.
    pub fn new(accounts: &'a [AccountInfo]) -> Result<Self, ProgramError> {
        let [klend, token, farms, instructions] = checked::exactly(accounts)?;
        expect_key(*klend, &KLEND_PROGRAM_ID, KaminoError::WrongProgram)?;
        expect_key(*token, &TOKEN_PROGRAM_ID, KaminoError::WrongProgram)?;
        expect_key(*farms, &FARMS_PROGRAM_ID, KaminoError::WrongProgram)?;
        expect_key(
            *instructions,
            &SYSVAR_INSTRUCTIONS_ID,
            KaminoError::WrongProgram,
        )?;
        Ok(Self {
            klend,
            token,
            farms,
            instructions,
        })
    }
}

/// The Ballast account as klend sees it: the owner of the obligation and of the token accounts
/// the venue uses. Its PDA signs for the obligation with the seeds read here.
#[derive(Clone, Copy, Debug)]
pub struct Owner<'a> {
    pub(super) info: &'a AccountInfo,
    pub(super) seeds: PdaSeeds,
}

impl<'a> Owner<'a> {
    /// Checks that `info` is a Ballast account ([`checked::Ballast::readable`]) and reads its
    /// signer seeds.
    ///
    /// Who may make the PDA sign is for the instruction to check: the owner's signature in an
    /// owner instruction, the protection rule in a keeper's.
    ///
    /// # Errors
    /// An error of [`checked::Ballast::readable`].
    pub fn new(info: &'a AccountInfo) -> Result<Self, ProgramError> {
        let account = checked::Ballast::readable(info)?;
        let seeds = PdaSeeds::of(&*account.read()?);
        Ok(Self { info, seeds })
    }

    /// The PDA: the Ballast account's address.
    #[must_use]
    pub fn key(&self) -> &'a Pubkey {
        self.info.key()
    }
}

/// The wallet that pays the rent of the accounts klend creates when the venue is opened.
#[derive(Clone, Copy, Debug)]
pub struct Payer<'a> {
    pub(super) info: &'a AccountInfo,
}

impl<'a> Payer<'a> {
    /// Checks that `info` signed and is writable.
    ///
    /// # Errors
    /// [`BallastError::MissingSignature`] or [`BallastError::NotWritable`].
    pub fn new(info: &'a AccountInfo) -> Result<Self, BallastError> {
        if !info.is_signer() {
            return Err(BallastError::MissingSignature);
        }
        writable(*info)?;
        Ok(Self { info })
    }
}

/// A reserve and the oracle accounts its refresh takes.
#[derive(Clone, Copy, Debug)]
pub struct ReserveAccounts<'a> {
    pub(super) reserve: &'a AccountInfo,
    /// Pyth, Switchboard price, Switchboard TWAP and Scope prices, in klend's order; the klend
    /// program where the reserve reads none. klend checks them against the reserve's
    /// configuration.
    pub(super) oracles: [&'a AccountInfo; 4],
}

impl<'a> ReserveAccounts<'a> {
    fn new(
        reserve: &'a AccountInfo,
        oracles: [&'a AccountInfo; 4],
        pinned: &Pubkey,
    ) -> Result<Self, ProgramError> {
        expect_key(*reserve, pinned, KaminoError::WrongReserve)?;
        klend_owned(*reserve)?;
        writable(*reserve)?;
        Ok(Self { reserve, oracles })
    }

    /// Reads the reserve with `read`.
    fn read<T>(
        &self,
        read: impl FnOnce(&Reserve<'_>) -> Result<T, ProgramError>,
    ) -> Result<T, ProgramError> {
        let data = self.reserve.try_borrow_data()?;
        read(&Reserve::new(&data)?)
    }
}

/// The accounts of a refresh: the market, the obligation, and both reserves with their oracles.
///
/// Every operation on the obligation takes them. klend runs an operation only on a reserve and
/// an obligation refreshed in the same slot, and the operation marks both stale, so Ballast
/// refreshes again before it reads the obligation.
///
/// Accounts, in order:
/// 0. the lending market;
/// 1. `[writable]` the obligation;
/// 2. `[writable]` the collateral reserve;
/// 3. to 6. its oracles: Pyth, Switchboard price, Switchboard TWAP and Scope prices, each the
///    klend program where the reserve reads none;
/// 7. `[writable]` the debt reserve;
/// 8. to 11. its oracles, likewise.
#[derive(Clone, Copy, Debug)]
pub struct Refresh<'a> {
    pub(super) lending_market: &'a AccountInfo,
    pub(super) obligation: &'a AccountInfo,
    pub(super) collateral: ReserveAccounts<'a>,
    pub(super) debt: ReserveAccounts<'a>,
}

impl<'a> Refresh<'a> {
    /// The number of accounts.
    pub const LEN: usize = 12;

    /// Checks the accounts against the venue's configuration.
    ///
    /// # Errors
    /// - [`BallastError::WrongAccountCount`] unless there are [`Self::LEN`] accounts;
    /// - [`KaminoError::WrongLendingMarket`], [`KaminoError::WrongObligation`] or
    ///   [`KaminoError::WrongReserve`] if an account is not the one `config` pinned;
    /// - [`KaminoError::ObligationClosed`] if klend closed the obligation;
    /// - [`KaminoError::NotKlendAccount`] if klend does not own an account;
    /// - [`BallastError::NotWritable`] if the obligation or a reserve is read-only.
    pub fn new(accounts: &'a [AccountInfo], config: &KaminoConfig) -> Result<Self, ProgramError> {
        let [
            lending_market,
            obligation,
            collateral_reserve,
            collateral_pyth,
            collateral_switchboard_price,
            collateral_switchboard_twap,
            collateral_scope,
            debt_reserve,
            debt_pyth,
            debt_switchboard_price,
            debt_switchboard_twap,
            debt_scope,
        ] = checked::exactly(accounts)?;
        expect_key(
            *lending_market,
            &config.lending_market,
            KaminoError::WrongLendingMarket,
        )?;
        klend_owned(*lending_market)?;
        expect_key(
            *obligation,
            &config.obligation,
            KaminoError::WrongObligation,
        )?;
        if obligation.data_is_empty() {
            return Err(KaminoError::ObligationClosed.into());
        }
        klend_owned(*obligation)?;
        writable(*obligation)?;
        let collateral = ReserveAccounts::new(
            collateral_reserve,
            [
                collateral_pyth,
                collateral_switchboard_price,
                collateral_switchboard_twap,
                collateral_scope,
            ],
            &config.collateral_reserve,
        )?;
        let debt = ReserveAccounts::new(
            debt_reserve,
            [
                debt_pyth,
                debt_switchboard_price,
                debt_switchboard_twap,
                debt_scope,
            ],
            &config.debt_reserve,
        )?;
        Ok(Self {
            lending_market,
            obligation,
            collateral,
            debt,
        })
    }

    /// The reserve of `side`, with its oracles.
    #[must_use]
    pub const fn reserve(&self, side: Side) -> &ReserveAccounts<'a> {
        match side {
            Side::Collateral => &self.collateral,
            Side::Debt => &self.debt,
        }
    }

    /// Whether klend has closed the obligation. A withdrawal that leaves the obligation with no
    /// position closes it, refunding its rent to the PDA; there is nothing left to refresh or
    /// read then.
    #[must_use]
    pub fn obligation_closed(&self) -> bool {
        self.obligation.data_is_empty()
    }

    /// The obligation's positions, each in the reserve of its side.
    ///
    /// # Errors
    /// - [`KaminoError::UnexpectedPosition`] if a position is in another reserve, or the
    ///   obligation holds more than one deposit or borrow;
    /// - [`KaminoError::WrongKlendAccountType`] if the obligation does not read as one;
    /// - a borrow error if the obligation's data is borrowed mutably.
    pub fn positions(&self) -> Result<Positions, ProgramError> {
        let data = self.obligation.try_borrow_data()?;
        let positions = Obligation::new(&data)?.positions()?;
        let collateral = self.collateral.reserve.key();
        let debt = self.debt.reserve.key();
        if positions
            .deposit
            .is_some_and(|deposit| deposit.reserve != *collateral)
            || positions
                .borrow
                .is_some_and(|borrow| borrow.reserve != *debt)
        {
            return Err(KaminoError::UnexpectedPosition.into());
        }
        Ok(positions)
    }

    /// The obligation's health as klend valued it at its last refresh, if that was in `slot`
    /// with prices that passed `required` ([`Obligation::health`]).
    ///
    /// # Errors
    /// An error of [`Obligation::health`]; [`KaminoError::WrongKlendAccountType`] if the
    /// obligation does not read as one; a borrow error if its data is borrowed mutably.
    pub fn health(&self, slot: u64, required: PriceChecks) -> Result<LendingHealth, ProgramError> {
        let data = self.obligation.try_borrow_data()?;
        Obligation::new(&data)?.health(slot, required)
    }
}

/// The obligation's accounts in a reserve's farm, as an operation takes them.
#[derive(Clone, Copy, Debug)]
pub struct FarmAccounts<'a> {
    /// The obligation's account in the farm (Kamino Farms' user state), or the klend program.
    pub(super) obligation_farm: &'a AccountInfo,
    /// The farm (Kamino Farms' farm state), or the klend program.
    pub(super) reserve_farm: &'a AccountInfo,
    /// Whether the reserve has the farm. Without one, both accounts are the klend program.
    pub(super) present: bool,
}

impl<'a> FarmAccounts<'a> {
    /// Checks the farm accounts of an operation against `farm`, the reserve's farm of the
    /// operation's side.
    fn existing(
        obligation_farm: &'a AccountInfo,
        reserve_farm: &'a AccountInfo,
        farm: Option<&Pubkey>,
    ) -> Result<Self, ProgramError> {
        let accounts = Self::new(obligation_farm, reserve_farm, farm)?;
        if accounts.present && !obligation_farm.is_owned_by(&FARMS_PROGRAM_ID) {
            return Err(KaminoError::WrongFarm.into());
        }
        Ok(accounts)
    }

    /// Checks farm accounts against `farm`: the farm is the reserve's and both accounts are
    /// writable, or both are the klend program if the reserve has no farm. The obligation's
    /// account in the farm need not exist yet: when the venue is opened, Kamino Farms creates
    /// it at its address.
    fn new(
        obligation_farm: &'a AccountInfo,
        reserve_farm: &'a AccountInfo,
        farm: Option<&Pubkey>,
    ) -> Result<Self, ProgramError> {
        let present = if let Some(farm) = farm {
            expect_key(*reserve_farm, farm, KaminoError::WrongFarm)?;
            writable(*reserve_farm)?;
            writable(*obligation_farm)?;
            true
        } else {
            expect_key(*obligation_farm, &KLEND_PROGRAM_ID, KaminoError::WrongFarm)?;
            expect_key(*reserve_farm, &KLEND_PROGRAM_ID, KaminoError::WrongFarm)?;
            false
        };
        Ok(Self {
            obligation_farm,
            reserve_farm,
            present,
        })
    }
}

/// The accounts of a deposit to the collateral reserve or a withdrawal from it, besides
/// [`Refresh`]'s.
///
/// Accounts, in order:
/// 0. the lending market's authority;
/// 1. the reserve's liquidity mint (JLP);
/// 2. `[writable]` the reserve's liquidity vault;
/// 3. `[writable]` the reserve's collateral mint;
/// 4. `[writable]` the reserve's collateral vault;
/// 5. `[writable]` the Ballast account's token account of the liquidity mint: the deposit's
///    source, the withdrawal's destination;
/// 6. `[writable]` the obligation's account in the reserve's collateral farm, or the klend
///    program if the reserve has no collateral farm;
/// 7. `[writable]` the reserve's collateral farm, or the klend program likewise.
#[derive(Clone, Copy, Debug)]
pub struct Collateral<'a> {
    pub(super) lending_market_authority: &'a AccountInfo,
    pub(super) liquidity_mint: &'a AccountInfo,
    pub(super) liquidity_supply_vault: &'a AccountInfo,
    pub(super) reserve_collateral_mint: &'a AccountInfo,
    pub(super) reserve_collateral_vault: &'a AccountInfo,
    pub(super) token_account: &'a AccountInfo,
    pub(super) farm: FarmAccounts<'a>,
}

impl<'a> Collateral<'a> {
    /// The number of accounts.
    pub const LEN: usize = 8;

    /// Checks the accounts against the collateral reserve of `refresh` and the PDA of `owner`.
    ///
    /// # Errors
    /// - [`BallastError::WrongAccountCount`] unless there are [`Self::LEN`] accounts;
    /// - [`KaminoError::UnsupportedTokenProgram`] if the reserve's token is not SPL Token's;
    /// - [`KaminoError::WrongReserveAccount`] if a mint or a vault is not the reserve's;
    /// - [`KaminoError::WrongTokenAccount`] if the token account is not the PDA's account of
    ///   the reserve's liquidity mint;
    /// - [`KaminoError::WrongFarm`] if the farm accounts do not match the reserve's collateral
    ///   farm;
    /// - [`BallastError::NotWritable`] if an account klend changes is read-only;
    /// - [`KaminoError::WrongKlendAccountType`] if the reserve does not read as one, or a
    ///   borrow error.
    pub fn new(
        accounts: &'a [AccountInfo],
        refresh: &Refresh<'a>,
        owner: &Owner<'a>,
    ) -> Result<Self, ProgramError> {
        let [
            lending_market_authority,
            liquidity_mint,
            liquidity_supply_vault,
            reserve_collateral_mint,
            reserve_collateral_vault,
            token_account,
            obligation_farm,
            reserve_farm,
        ] = checked::exactly(accounts)?;
        refresh.collateral.read(|reserve| {
            supported_token_program(*reserve)?;
            expect_key(
                *liquidity_mint,
                reserve.liquidity_mint(),
                KaminoError::WrongReserveAccount,
            )?;
            for (info, key) in [
                (liquidity_supply_vault, reserve.liquidity_supply_vault()),
                (reserve_collateral_mint, reserve.collateral_mint()),
                (reserve_collateral_vault, reserve.collateral_supply_vault()),
            ] {
                expect_key(*info, key, KaminoError::WrongReserveAccount)?;
                writable(*info)?;
            }
            token_account_of(*token_account, reserve.liquidity_mint(), owner.key())?;
            let farm = FarmAccounts::existing(
                obligation_farm,
                reserve_farm,
                reserve.farm(FarmKind::Collateral),
            )?;
            Ok(Self {
                lending_market_authority,
                liquidity_mint,
                liquidity_supply_vault,
                reserve_collateral_mint,
                reserve_collateral_vault,
                token_account,
                farm,
            })
        })
    }
}

/// The accounts of a borrow from the debt reserve or a repayment to it, besides [`Refresh`]'s.
///
/// Accounts, in order:
/// 0. the lending market's authority;
/// 1. the reserve's liquidity mint (USDC);
/// 2. `[writable]` the reserve's liquidity vault;
/// 3. `[writable]` the reserve's fee vault, which a borrow pays its fee to;
/// 4. `[writable]` the Ballast account's token account of the liquidity mint: the borrow's
///    destination, the repayment's source;
/// 5. `[writable]` the obligation's account in the reserve's debt farm, or the klend program if
///    the reserve has no debt farm;
/// 6. `[writable]` the reserve's debt farm, or the klend program likewise.
///
/// A repayment does not pass the fee vault to klend. The group keeps it so that one account
/// list serves both directions: a protection instruction decides on chain which it makes.
#[derive(Clone, Copy, Debug)]
pub struct Debt<'a> {
    pub(super) lending_market_authority: &'a AccountInfo,
    pub(super) liquidity_mint: &'a AccountInfo,
    pub(super) liquidity_supply_vault: &'a AccountInfo,
    pub(super) fee_vault: &'a AccountInfo,
    pub(super) token_account: &'a AccountInfo,
    pub(super) farm: FarmAccounts<'a>,
}

impl<'a> Debt<'a> {
    /// The number of accounts.
    pub const LEN: usize = 7;

    /// Checks the accounts against the debt reserve of `refresh` and the PDA of `owner`.
    ///
    /// # Errors
    /// As [`Collateral::new`], for the debt reserve and its debt farm.
    pub fn new(
        accounts: &'a [AccountInfo],
        refresh: &Refresh<'a>,
        owner: &Owner<'a>,
    ) -> Result<Self, ProgramError> {
        let [
            lending_market_authority,
            liquidity_mint,
            liquidity_supply_vault,
            fee_vault,
            token_account,
            obligation_farm,
            reserve_farm,
        ] = checked::exactly(accounts)?;
        refresh.debt.read(|reserve| {
            supported_token_program(*reserve)?;
            expect_key(
                *liquidity_mint,
                reserve.liquidity_mint(),
                KaminoError::WrongReserveAccount,
            )?;
            for (info, key) in [
                (liquidity_supply_vault, reserve.liquidity_supply_vault()),
                (fee_vault, reserve.liquidity_fee_vault()),
            ] {
                expect_key(*info, key, KaminoError::WrongReserveAccount)?;
                writable(*info)?;
            }
            token_account_of(*token_account, reserve.liquidity_mint(), owner.key())?;
            let farm = FarmAccounts::existing(
                obligation_farm,
                reserve_farm,
                reserve.farm(FarmKind::Debt),
            )?;
            Ok(Self {
                lending_market_authority,
                liquidity_mint,
                liquidity_supply_vault,
                fee_vault,
                token_account,
                farm,
            })
        })
    }
}

/// The accounts that open the venue: klend creates the PDA's user metadata and its obligation
/// in the JLP market, and Kamino Farms the obligation's accounts in the reserves' farms.
///
/// The market and the reserves must be the JLP market's ([`JLP_MARKET`], [`JLP_RESERVE`],
/// [`USDC_RESERVE`]): the venue opens nowhere else, so no other address can be pinned for good.
/// The accounts klend creates are not derived here: klend derives each from its seeds and
/// refuses any other address, so the obligation pinned is the PDA's default obligation in the
/// market.
///
/// Accounts, in order:
/// 0. the lending market;
/// 1. the lending market's authority;
/// 2. `[writable]` the collateral reserve;
/// 3. `[writable]` its collateral farm, or the klend program if it has none;
/// 4. `[writable]` the obligation's account in that farm, which Kamino Farms creates; the
///    klend program if the reserve has no collateral farm;
/// 5. `[writable]` the debt reserve;
/// 6. `[writable]` its debt farm, or the klend program if it has none;
/// 7. `[writable]` the obligation's account in that farm, or the klend program likewise;
/// 8. `[writable]` the obligation, which klend creates;
/// 9. `[writable]` the PDA's user metadata, which klend creates;
/// 10. the rent sysvar;
/// 11. the System Program.
#[derive(Clone, Copy, Debug)]
pub struct Open<'a> {
    pub(super) lending_market: &'a AccountInfo,
    pub(super) lending_market_authority: &'a AccountInfo,
    pub(super) collateral_reserve: &'a AccountInfo,
    pub(super) collateral_farm: FarmAccounts<'a>,
    pub(super) debt_reserve: &'a AccountInfo,
    pub(super) debt_farm: FarmAccounts<'a>,
    pub(super) obligation: &'a AccountInfo,
    pub(super) user_metadata: &'a AccountInfo,
    pub(super) rent: &'a AccountInfo,
    pub(super) system_program: &'a AccountInfo,
}

impl<'a> Open<'a> {
    /// The number of accounts.
    pub const LEN: usize = 12;

    /// Checks the accounts.
    ///
    /// # Errors
    /// - [`BallastError::WrongAccountCount`] unless there are [`Self::LEN`] accounts;
    /// - [`KaminoError::WrongLendingMarket`] or [`KaminoError::WrongReserve`] if the market or
    ///   a reserve is not the JLP market's, or a reserve records another market;
    /// - [`KaminoError::NotKlendAccount`] or [`KaminoError::WrongKlendAccountType`] if the
    ///   market or a reserve is not klend's account of its type;
    /// - [`KaminoError::UnsupportedTokenProgram`] if a reserve's token is not SPL Token's;
    /// - [`KaminoError::WrongFarm`] if farm accounts do not match the reserve's farm;
    /// - [`KaminoError::WrongProgram`] if the rent sysvar or the System Program is another
    ///   account;
    /// - [`BallastError::NotWritable`] if an account klend changes or creates is read-only.
    pub fn new(accounts: &'a [AccountInfo]) -> Result<Self, ProgramError> {
        let [
            lending_market,
            lending_market_authority,
            collateral_reserve,
            collateral_reserve_farm,
            collateral_obligation_farm,
            debt_reserve,
            debt_reserve_farm,
            debt_obligation_farm,
            obligation,
            user_metadata,
            rent,
            system_program,
        ] = checked::exactly(accounts)?;
        expect_key(
            *lending_market,
            &JLP_MARKET,
            KaminoError::WrongLendingMarket,
        )?;
        klend_owned(*lending_market)?;
        if lending_market
            .try_borrow_data()?
            .get(..LENDING_MARKET_DISCRIMINATOR.len())
            != Some(LENDING_MARKET_DISCRIMINATOR.as_slice())
        {
            return Err(KaminoError::WrongKlendAccountType.into());
        }
        let collateral_farm = opened_reserve(
            collateral_reserve,
            &JLP_RESERVE,
            Side::Collateral,
            collateral_obligation_farm,
            collateral_reserve_farm,
        )?;
        let debt_farm = opened_reserve(
            debt_reserve,
            &USDC_RESERVE,
            Side::Debt,
            debt_obligation_farm,
            debt_reserve_farm,
        )?;
        writable(*obligation)?;
        writable(*user_metadata)?;
        expect_key(*rent, &SYSVAR_RENT_ID, KaminoError::WrongProgram)?;
        expect_key(
            *system_program,
            &SYSTEM_PROGRAM_ID,
            KaminoError::WrongProgram,
        )?;
        Ok(Self {
            lending_market,
            lending_market_authority,
            collateral_reserve,
            collateral_farm,
            debt_reserve,
            debt_farm,
            obligation,
            user_metadata,
            rent,
            system_program,
        })
    }

    /// The configuration the venue is opened with: these accounts' market, obligation and
    /// reserves.
    #[must_use]
    pub fn config(&self) -> KaminoConfig {
        KaminoConfig::new(
            *self.lending_market.key(),
            *self.obligation.key(),
            *self.collateral_reserve.key(),
            *self.debt_reserve.key(),
        )
    }
}

/// Checks a reserve the venue is opened with, expected at `address`, and its farm accounts for
/// `side`.
fn opened_reserve<'a>(
    reserve: &'a AccountInfo,
    address: &Pubkey,
    side: Side,
    obligation_farm: &'a AccountInfo,
    reserve_farm: &'a AccountInfo,
) -> Result<FarmAccounts<'a>, ProgramError> {
    expect_key(*reserve, address, KaminoError::WrongReserve)?;
    klend_owned(*reserve)?;
    writable(*reserve)?;
    let data = reserve.try_borrow_data()?;
    let reserve = Reserve::new(&data)?;
    if reserve.lending_market() != &JLP_MARKET {
        return Err(KaminoError::WrongLendingMarket.into());
    }
    supported_token_program(reserve)?;
    FarmAccounts::new(
        obligation_farm,
        reserve_farm,
        reserve.farm(side.farm_kind()),
    )
}

/// Checks that `info` is at `key`, failing with `error`.
fn expect_key(info: AccountInfo, key: &Pubkey, error: KaminoError) -> Result<(), KaminoError> {
    if info.key() == key {
        Ok(())
    } else {
        Err(error)
    }
}

/// Checks that klend owns `info`.
fn klend_owned(info: AccountInfo) -> Result<(), KaminoError> {
    if info.is_owned_by(&KLEND_PROGRAM_ID) {
        Ok(())
    } else {
        Err(KaminoError::NotKlendAccount)
    }
}

/// Checks that `info` was passed writable.
fn writable(info: AccountInfo) -> Result<(), BallastError> {
    if info.is_writable() {
        Ok(())
    } else {
        Err(BallastError::NotWritable)
    }
}

/// Checks that the reserve's token is an SPL Token mint, the only kind the adapter supports.
fn supported_token_program(reserve: Reserve<'_>) -> Result<(), KaminoError> {
    if reserve.liquidity_token_program() == &TOKEN_PROGRAM_ID {
        Ok(())
    } else {
        Err(KaminoError::UnsupportedTokenProgram)
    }
}

/// Checks that `info` is a writable SPL Token account of `mint` owned by `owner`.
fn token_account_of(info: AccountInfo, mint: &Pubkey, owner: &Pubkey) -> Result<(), ProgramError> {
    if !info.is_owned_by(&TOKEN_PROGRAM_ID) {
        return Err(KaminoError::WrongTokenAccount.into());
    }
    writable(info)?;
    let data = info.try_borrow_data()?;
    if data.len() != TOKEN_ACCOUNT_LEN
        || data.get(TOKEN_ACCOUNT_MINT) != Some(mint.as_slice())
        || data.get(TOKEN_ACCOUNT_OWNER) != Some(owner.as_slice())
    {
        return Err(KaminoError::WrongTokenAccount.into());
    }
    Ok(())
}

#[cfg(test)]
#[allow(
    clippy::arithmetic_side_effects,
    reason = "offsets into a fixed list of test accounts"
)]
mod tests {
    use klend_interface::state::{LendingMarket, SplDiscriminate};

    use super::*;
    use crate::venues::kamino::last_update::tests::last_update;
    use crate::venues::kamino::test_accounts::{
        self as fixture, AUTHORITY, Account, Accounts, JLP, OBLIGATION, PDA, USDC, WALLET, at,
        their,
    };

    /// The accounts of an operation, with `change` made to them.
    fn operation(change: impl FnOnce(&mut Vec<Account>)) -> Accounts {
        let mut accounts = fixture::operation_accounts();
        change(&mut accounts);
        Accounts::new(accounts)
    }

    fn programs_of(infos: &[AccountInfo]) -> Result<Programs<'_>, ProgramError> {
        Programs::new(&infos[at::PROGRAMS..at::REFRESH])
    }

    fn refresh_of(infos: &[AccountInfo]) -> Result<Refresh<'_>, ProgramError> {
        Refresh::new(&infos[at::REFRESH..at::COLLATERAL], &fixture::config())
    }

    fn owner_of(infos: &[AccountInfo]) -> Owner<'_> {
        Owner::new(&infos[at::BALLAST]).unwrap()
    }

    fn collateral_of(infos: &[AccountInfo]) -> Result<Collateral<'_>, ProgramError> {
        Collateral::new(
            &infos[at::COLLATERAL..at::DEBT],
            &refresh_of(infos).unwrap(),
            &owner_of(infos),
        )
    }

    fn debt_of(infos: &[AccountInfo]) -> Result<Debt<'_>, ProgramError> {
        Debt::new(
            &infos[at::DEBT..at::END],
            &refresh_of(infos).unwrap(),
            &owner_of(infos),
        )
    }

    /// The error of `result`, which must have failed.
    fn error<T: core::fmt::Debug>(result: Result<T, ProgramError>) -> ProgramError {
        result.unwrap_err()
    }

    /// `error` as the program returns it.
    fn code(error: impl Into<ProgramError>) -> ProgramError {
        error.into()
    }

    /// A case of a check: what it is, the change to the accounts that makes it, and the error it
    /// gets.
    type Case<'a> = (
        &'static str,
        Box<dyn Fn(&mut Vec<Account>) + 'a>,
        ProgramError,
    );

    #[test]
    fn the_market_discriminator_is_klends() {
        assert_eq!(
            LENDING_MARKET_DISCRIMINATOR,
            LendingMarket::SPL_DISCRIMINATOR_SLICE
        );
    }

    #[test]
    fn a_group_takes_exactly_its_accounts() {
        let accounts = Accounts::new(fixture::operation_accounts());
        let infos = accounts.infos();
        let wrong = code(BallastError::WrongAccountCount);
        let refresh = refresh_of(infos).unwrap();
        let owner = owner_of(infos);
        // One account fewer, and one more: the next group's first.
        for end in [at::REFRESH - 1, at::REFRESH + 1] {
            assert_eq!(error(Programs::new(&infos[at::PROGRAMS..end])), wrong);
        }
        for end in [at::COLLATERAL - 1, at::COLLATERAL + 1] {
            let config = fixture::config();
            assert_eq!(
                error(Refresh::new(&infos[at::REFRESH..end], &config)),
                wrong
            );
        }
        for end in [at::DEBT - 1, at::DEBT + 1] {
            let group = &infos[at::COLLATERAL..end];
            assert_eq!(error(Collateral::new(group, &refresh, &owner)), wrong);
        }
        assert_eq!(
            error(Debt::new(&infos[at::DEBT..at::END - 1], &refresh, &owner)),
            wrong
        );
        assert_eq!(
            error(Debt::new(&infos[at::DEBT - 1..at::END], &refresh, &owner)),
            wrong
        );
        let lens = [
            (Programs::LEN, at::REFRESH - at::PROGRAMS),
            (Refresh::LEN, at::COLLATERAL - at::REFRESH),
            (Collateral::LEN, at::DEBT - at::COLLATERAL),
            (Debt::LEN, at::END - at::DEBT),
            (Open::LEN, fixture::open_accounts().len()),
        ];
        for (len, fixture_len) in lens {
            assert_eq!(len, fixture_len);
        }
    }

    #[test]
    fn programs_are_checked_by_address() {
        let accounts = operation(|_| {});
        let programs = programs_of(accounts.infos()).unwrap();
        assert_eq!(programs.klend.key(), &KLEND_PROGRAM_ID);
        assert_eq!(programs.instructions.key(), &SYSVAR_INSTRUCTIONS_ID);
        for place in 0..Programs::LEN {
            // Each place given the program of the next.
            let accounts = operation(|accounts| {
                let next = accounts[at::PROGRAMS + (place + 1) % Programs::LEN].clone();
                accounts[at::PROGRAMS + place] = next;
            });
            assert_eq!(
                error(programs_of(accounts.infos())),
                code(KaminoError::WrongProgram),
                "{place}"
            );
        }
    }

    #[test]
    fn the_owner_is_a_ballast_account_and_signs_with_its_seeds() {
        let accounts = operation(|_| {});
        let owner = owner_of(accounts.infos());
        assert_eq!(owner.key(), &PDA);
        assert_eq!(owner.seeds, PdaSeeds::of(&fixture::ballast_state()));
        // A token account of the PDA is not the PDA.
        let infos = accounts.infos();
        assert_eq!(
            error(Owner::new(&infos[at::COLLATERAL + 5])),
            code(BallastError::WrongAccountOwner)
        );
    }

    #[test]
    fn the_payer_signs_and_is_writable() {
        let wallet = Account::empty(WALLET);
        let accounts = Accounts::new([
            wallet.clone().signer().writable(),
            wallet.clone().writable(),
            wallet.signer(),
        ]);
        let infos = accounts.infos();
        assert!(Payer::new(&infos[0]).is_ok());
        assert_eq!(
            Payer::new(&infos[1]).unwrap_err(),
            BallastError::MissingSignature
        );
        assert_eq!(
            Payer::new(&infos[2]).unwrap_err(),
            BallastError::NotWritable
        );
    }

    #[test]
    fn the_refresh_accounts_are_the_pinned_ones() {
        let accounts = operation(|_| {});
        let refresh = refresh_of(accounts.infos()).unwrap();
        assert_eq!(refresh.lending_market.key(), &JLP_MARKET);
        assert_eq!(refresh.obligation.key(), &OBLIGATION);
        assert_eq!(
            refresh.reserve(Side::Collateral).reserve.key(),
            &JLP_RESERVE
        );
        assert_eq!(refresh.reserve(Side::Debt).reserve.key(), &USDC_RESERVE);
        assert_eq!(
            refresh.reserve(Side::Debt).oracles[3].key(),
            &USDC.scope_prices
        );
        assert!(!refresh.obligation_closed());
    }

    #[test]
    fn a_refresh_account_other_than_the_pinned_one_is_refused() {
        let market = at::REFRESH;
        let obligation = at::REFRESH + 1;
        let collateral = at::REFRESH + 2;
        let debt = at::REFRESH + 7;
        let cases: [Case<'_>; 9] = [
            (
                "another market",
                Box::new(|accounts| accounts[market].key = [0x99; 32]),
                code(KaminoError::WrongLendingMarket),
            ),
            (
                "the market owned by another program",
                Box::new(|accounts| accounts[market].owner = [0x99; 32]),
                code(KaminoError::NotKlendAccount),
            ),
            (
                "another obligation",
                Box::new(|accounts| accounts[obligation].key = [0x99; 32]),
                code(KaminoError::WrongObligation),
            ),
            (
                "a closed obligation",
                Box::new(|accounts| accounts[obligation] = Account::empty(OBLIGATION).writable()),
                code(KaminoError::ObligationClosed),
            ),
            (
                "an obligation owned by another program",
                Box::new(|accounts| accounts[obligation].owner = [0x99; 32]),
                code(KaminoError::NotKlendAccount),
            ),
            (
                "a read-only obligation",
                Box::new(|accounts| accounts[obligation].writable = false),
                code(BallastError::NotWritable),
            ),
            (
                "the reserves swapped",
                Box::new(|accounts| accounts.swap(collateral, debt)),
                code(KaminoError::WrongReserve),
            ),
            (
                "a reserve owned by another program",
                Box::new(|accounts| accounts[debt].owner = [0x99; 32]),
                code(KaminoError::NotKlendAccount),
            ),
            (
                "a read-only reserve",
                Box::new(|accounts| accounts[collateral].writable = false),
                code(BallastError::NotWritable),
            ),
        ];
        for (case, change, expected) in cases {
            let accounts = operation(change);
            assert_eq!(error(refresh_of(accounts.infos())), expected, "{case}");
        }
    }

    #[test]
    fn positions_must_be_in_the_reserves_of_their_sides() {
        for (deposit, borrow) in [(true, true), (true, false), (false, true), (false, false)] {
            let accounts = operation(|accounts| {
                accounts[at::REFRESH + 1] = fixture::obligation(deposit, borrow);
            });
            let positions = refresh_of(accounts.infos()).unwrap().positions().unwrap();
            assert_eq!(positions.deposit.is_some(), deposit);
            assert_eq!(positions.borrow.is_some(), borrow);
        }
        let misplaced = [
            fixture::obligation_with(|obligation| {
                obligation.deposits[0].deposit_reserve = their(USDC_RESERVE);
            }),
            fixture::obligation_with(|obligation| {
                obligation.borrows[0].borrow_reserve = their(JLP_RESERVE);
            }),
        ];
        for obligation in misplaced {
            let accounts = operation(|accounts| accounts[at::REFRESH + 1] = obligation);
            let refresh = refresh_of(accounts.infos()).unwrap();
            assert_eq!(
                error(refresh.positions()),
                code(KaminoError::UnexpectedPosition)
            );
        }
    }

    #[test]
    fn health_is_read_only_from_a_fresh_refresh() {
        let accounts = operation(|accounts| {
            accounts[at::REFRESH + 1] = fixture::obligation_with(|obligation| {
                obligation.last_update =
                    bytemuck::cast(last_update(7, false, PriceChecks::LIQUIDATION));
            });
        });
        let refresh = refresh_of(accounts.infos()).unwrap();
        assert!(refresh.health(7, PriceChecks::LIQUIDATION).is_ok());
        assert_eq!(
            error(refresh.health(8, PriceChecks::LIQUIDATION)),
            code(KaminoError::ObligationStale)
        );
        assert_eq!(
            error(refresh.health(7, PriceChecks::ALL)),
            code(KaminoError::PriceChecksMissing)
        );
    }

    #[test]
    fn the_collateral_accounts_are_the_reserves() {
        let accounts = operation(|_| {});
        let collateral = collateral_of(accounts.infos()).unwrap();
        assert_eq!(collateral.liquidity_mint.key(), &JLP.liquidity_mint);
        assert_eq!(collateral.token_account.key(), &JLP.token_account);
        assert!(collateral.farm.present);
        assert_eq!(collateral.farm.reserve_farm.key(), &JLP.farm);
    }

    #[test]
    fn a_collateral_account_other_than_the_reserves_is_refused() {
        let place = |n: usize| at::COLLATERAL + n;
        let cases: [Case<'_>; 13] = [
            (
                "the debt reserve's mint",
                Box::new(move |accounts| accounts[place(1)].key = USDC.liquidity_mint),
                code(KaminoError::WrongReserveAccount),
            ),
            (
                "the debt reserve's vault",
                Box::new(move |accounts| accounts[place(2)].key = USDC.liquidity_supply_vault),
                code(KaminoError::WrongReserveAccount),
            ),
            (
                "a read-only liquidity vault",
                Box::new(move |accounts| accounts[place(2)].writable = false),
                code(BallastError::NotWritable),
            ),
            (
                "another collateral mint",
                Box::new(move |accounts| accounts[place(3)].key = USDC.collateral_mint),
                code(KaminoError::WrongReserveAccount),
            ),
            (
                "the liquidity vault as the collateral vault",
                Box::new(move |accounts| accounts[place(4)].key = JLP.liquidity_supply_vault),
                code(KaminoError::WrongReserveAccount),
            ),
            (
                "the PDA's account of the debt token",
                Box::new(move |accounts| {
                    accounts[place(5)] =
                        Account::token(USDC.token_account, USDC.liquidity_mint, PDA);
                }),
                code(KaminoError::WrongTokenAccount),
            ),
            (
                "the wallet's account of the collateral token",
                Box::new(move |accounts| {
                    accounts[place(5)] =
                        Account::token(JLP.token_account, JLP.liquidity_mint, WALLET);
                }),
                code(KaminoError::WrongTokenAccount),
            ),
            (
                "the reserve's vault as the PDA's account",
                Box::new(move |accounts| {
                    accounts[place(5)] =
                        Account::token(JLP.liquidity_supply_vault, JLP.liquidity_mint, AUTHORITY);
                }),
                code(KaminoError::WrongTokenAccount),
            ),
            (
                "a token account of another program",
                Box::new(move |accounts| accounts[place(5)].owner = [0x99; 32]),
                code(KaminoError::WrongTokenAccount),
            ),
            (
                "a token account of another size",
                Box::new(move |accounts| accounts[place(5)].data.push(0)),
                code(KaminoError::WrongTokenAccount),
            ),
            (
                "a read-only token account",
                Box::new(move |accounts| accounts[place(5)].writable = false),
                code(BallastError::NotWritable),
            ),
            (
                "the debt reserve's farm",
                Box::new(move |accounts| accounts[place(7)].key = USDC.farm),
                code(KaminoError::WrongFarm),
            ),
            (
                "the obligation's farm account owned by another program",
                Box::new(move |accounts| accounts[place(6)].owner = [0x99; 32]),
                code(KaminoError::WrongFarm),
            ),
        ];
        for (case, change, expected) in cases {
            let accounts = operation(change);
            assert_eq!(error(collateral_of(accounts.infos())), expected, "{case}");
        }
    }

    #[test]
    fn farm_accounts_follow_the_reserves_farm() {
        // A reserve with a farm needs the farm accounts, not the klend program.
        let accounts = operation(|accounts| {
            accounts[at::COLLATERAL + 6] = fixture::absent();
            accounts[at::COLLATERAL + 7] = fixture::absent();
        });
        assert_eq!(
            error(collateral_of(accounts.infos())),
            code(KaminoError::WrongFarm)
        );
        // A reserve without one takes the klend program in both places, and nothing else.
        let without_farm = |farm_accounts: [Account; 2]| {
            operation(|accounts| {
                accounts[at::REFRESH + 2] = fixture::reserve(&JLP, false);
                let [obligation_farm, farm] = farm_accounts;
                accounts[at::COLLATERAL + 6] = obligation_farm;
                accounts[at::COLLATERAL + 7] = farm;
            })
        };
        let accounts = without_farm([fixture::absent(), fixture::absent()]);
        assert!(!collateral_of(accounts.infos()).unwrap().farm.present);
        let given = fixture::operation_accounts();
        let accounts = without_farm([
            given[at::COLLATERAL + 6].clone(),
            given[at::COLLATERAL + 7].clone(),
        ]);
        assert_eq!(
            error(collateral_of(accounts.infos())),
            code(KaminoError::WrongFarm)
        );
    }

    #[test]
    fn a_token_other_than_spl_tokens_is_refused() {
        let token_2022 = [0x22; 32];
        let accounts = operation(|accounts| {
            accounts[at::REFRESH + 2] = fixture::reserve_with(&JLP, true, |reserve| {
                reserve.liquidity.token_program = their(token_2022);
            });
        });
        assert_eq!(
            error(collateral_of(accounts.infos())),
            code(KaminoError::UnsupportedTokenProgram)
        );
    }

    #[test]
    fn the_debt_accounts_are_the_reserves() {
        let accounts = operation(|_| {});
        let debt = debt_of(accounts.infos()).unwrap();
        assert_eq!(debt.fee_vault.key(), &USDC.fee_vault);
        assert_eq!(debt.token_account.key(), &USDC.token_account);
        assert_eq!(debt.farm.reserve_farm.key(), &USDC.farm);
        let place = |n: usize| at::DEBT + n;
        let cases: [Case<'_>; 5] = [
            (
                "the collateral reserve's mint",
                Box::new(move |accounts| accounts[place(1)].key = JLP.liquidity_mint),
                code(KaminoError::WrongReserveAccount),
            ),
            (
                "the liquidity vault as the fee vault",
                Box::new(move |accounts| accounts[place(3)].key = USDC.liquidity_supply_vault),
                code(KaminoError::WrongReserveAccount),
            ),
            (
                "a read-only fee vault",
                Box::new(move |accounts| accounts[place(3)].writable = false),
                code(BallastError::NotWritable),
            ),
            (
                "the PDA's account of the collateral token",
                Box::new(move |accounts| {
                    accounts[place(4)] = Account::token(JLP.token_account, JLP.liquidity_mint, PDA);
                }),
                code(KaminoError::WrongTokenAccount),
            ),
            (
                "the collateral reserve's farm",
                Box::new(move |accounts| accounts[place(6)].key = JLP.farm),
                code(KaminoError::WrongFarm),
            ),
        ];
        for (case, change, expected) in cases {
            let accounts = operation(change);
            assert_eq!(error(debt_of(accounts.infos())), expected, "{case}");
        }
    }

    /// The accounts that open the venue, with `change` made to them.
    fn opening(change: impl FnOnce(&mut Vec<Account>)) -> Accounts {
        let mut accounts = fixture::open_accounts();
        change(&mut accounts);
        Accounts::new(accounts)
    }

    #[test]
    fn opening_pins_the_jlp_markets_accounts() {
        let accounts = opening(|_| {});
        let open = Open::new(accounts.infos()).unwrap();
        assert_eq!(open.config(), fixture::config());
        assert!(open.collateral_farm.present && open.debt_farm.present);
        // A reserve without a farm opens with the klend program in its farm places.
        let accounts = opening(|accounts| {
            accounts[5] = fixture::reserve(&USDC, false);
            accounts[6] = fixture::absent();
            accounts[7] = fixture::absent();
        });
        let open = Open::new(accounts.infos()).unwrap();
        assert!(open.collateral_farm.present && !open.debt_farm.present);
    }

    #[test]
    fn opening_anywhere_else_is_refused() {
        let other_market = [0x99; 32];
        let cases: [Case<'_>; 10] = [
            (
                "another market",
                Box::new(move |accounts| accounts[0].key = other_market),
                code(KaminoError::WrongLendingMarket),
            ),
            (
                "the market owned by another program",
                Box::new(|accounts| accounts[0].owner = [0x99; 32]),
                code(KaminoError::NotKlendAccount),
            ),
            (
                "a reserve in the market's place",
                Box::new(|accounts| accounts[0].data = fixture::reserve(&JLP, true).data),
                code(KaminoError::WrongKlendAccountType),
            ),
            (
                "the reserves swapped",
                Box::new(|accounts| accounts.swap(2, 5)),
                code(KaminoError::WrongReserve),
            ),
            (
                "a reserve of another market",
                Box::new(move |accounts| {
                    accounts[5] = fixture::reserve_with(&USDC, true, |reserve| {
                        reserve.lending_market = their(other_market);
                    });
                }),
                code(KaminoError::WrongLendingMarket),
            ),
            (
                "another farm",
                Box::new(|accounts| accounts[3].key = USDC.farm),
                code(KaminoError::WrongFarm),
            ),
            (
                "a read-only obligation",
                Box::new(|accounts| accounts[8].writable = false),
                code(BallastError::NotWritable),
            ),
            (
                "a read-only user metadata",
                Box::new(|accounts| accounts[9].writable = false),
                code(BallastError::NotWritable),
            ),
            (
                "another sysvar",
                Box::new(|accounts| accounts[10].key = SYSVAR_INSTRUCTIONS_ID),
                code(KaminoError::WrongProgram),
            ),
            (
                "another program",
                Box::new(|accounts| accounts[11] = Account::program(TOKEN_PROGRAM_ID)),
                code(KaminoError::WrongProgram),
            ),
        ];
        for (case, change, expected) in cases {
            let accounts = opening(change);
            assert_eq!(error(Open::new(accounts.infos())), expected, "{case}");
        }
    }
}
