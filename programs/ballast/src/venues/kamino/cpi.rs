//! The calls into klend, each made with checked accounts.
//!
//! A call takes the groups of [`super::accounts`], so it passes klend only accounts the adapter
//! checked, each in its place. The PDA signs, with the Ballast account's seeds, the calls klend
//! requires the obligation's owner to sign: the four operations and the creation of the user
//! metadata and the obligation. The refreshes and the farm accounts need no signature and get
//! none.
//!
//! Each `*_call` function builds a call without sending it, so the host tests can compare what
//! is sent with the accounts given; the function of the same name without `_call` sends it.
//! Off-chain, sending checks that each account matches its place and is not borrowed, then
//! does nothing: the fork tests send the same instructions to klend.

use pinocchio::ProgramResult;
use pinocchio::account_info::AccountInfo;
use pinocchio::cpi::invoke_signed_with_bounds;
use pinocchio::instruction::{Seed, Signer};
use pinocchio::program_error::ProgramError;
use pinocchio::pubkey::Pubkey;

use super::KLEND_PROGRAM_ID;
use super::accounts::{
    Collateral, Debt, FarmAccounts, Open, Owner, Payer, Programs, Refresh, Side,
};
use super::encode::{
    self, BorrowKeys, DepositKeys, FarmKeys, InitObligationFarmKeys, InitObligationKeys,
    InitUserMetadataKeys, KlendInstruction, RefreshReserveKeys, RepayKeys, WithdrawKeys,
};
use crate::error::BallastError;
use crate::state::{BallastAccount, SEED};

/// The signer seeds of a Ballast account's address, copied out of the account so that no borrow
/// of its data is held while klend runs.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct PdaSeeds {
    owner: Pubkey,
    index: [u8; 2],
    bump: [u8; 1],
}

impl PdaSeeds {
    /// The seeds of `account`'s address, with its bump.
    #[must_use]
    pub fn of(account: &BallastAccount) -> Self {
        Self {
            owner: account.owner,
            index: *account.index.bytes(),
            bump: [account.bump],
        }
    }

    /// The seeds as the runtime takes them: [`BallastAccount::seeds`], then the bump.
    #[must_use]
    pub fn seeds(&self) -> [Seed<'_>; 4] {
        [
            Seed::from(SEED),
            Seed::from(&self.owner),
            Seed::from(&self.index),
            Seed::from(&self.bump),
        ]
    }
}

/// A call into klend: the instruction, and the account given for each of its places.
#[derive(Clone, Debug)]
pub struct Call<'a, const ACCOUNTS: usize, const DATA: usize> {
    instruction: KlendInstruction<'a, ACCOUNTS, DATA>,
    /// The account of each place, in order. Places the instruction does not take are filled
    /// with an account the call never sends.
    infos: [&'a AccountInfo; ACCOUNTS],
}

impl<'a, const ACCOUNTS: usize, const DATA: usize> Call<'a, ACCOUNTS, DATA> {
    /// The instruction.
    #[must_use]
    pub const fn instruction(&self) -> &KlendInstruction<'a, ACCOUNTS, DATA> {
        &self.instruction
    }

    /// The account given for each of the instruction's places, in order.
    #[must_use]
    pub fn infos(&self) -> &[&'a AccountInfo] {
        // The instruction never takes more places than there are: `encode` sets its length.
        self.infos
            .get(..self.instruction.accounts().len())
            .unwrap_or(&[])
    }

    /// Sends the call with no signature but the transaction's.
    ///
    /// # Errors
    /// What klend returns; off-chain, an account that does not match its place or is
    /// borrowed.
    pub fn invoke(&self) -> ProgramResult {
        invoke_signed_with_bounds::<ACCOUNTS>(&self.instruction.instruction(), &self.infos, &[])
    }

    /// Sends the call with the PDA of `owner` signing.
    ///
    /// # Errors
    /// As [`Self::invoke`].
    pub fn invoke_signed(&self, owner: &Owner<'_>) -> ProgramResult {
        let seeds = owner.seeds.seeds();
        invoke_signed_with_bounds::<ACCOUNTS>(
            &self.instruction.instruction(),
            &self.infos,
            &[Signer::from(&seeds)],
        )
    }
}

/// The key of an oracle account as klend takes it: absent where it is the klend program.
fn oracle(info: &AccountInfo) -> Option<&Pubkey> {
    let key = info.key();
    (key != &KLEND_PROGRAM_ID).then_some(key)
}

/// The keys of farm accounts as klend takes them: absent where the reserve has no farm.
fn farm_keys<'a>(farm: &FarmAccounts<'a>) -> Option<FarmKeys<'a>> {
    farm.present.then(|| FarmKeys {
        obligation_farm_user_state: farm.obligation_farm.key(),
        reserve_farm_state: farm.reserve_farm.key(),
    })
}

/// Checks that the Ballast account is writable: klend takes the owner writable for a deposit
/// and a withdrawal.
fn writable_owner(owner: &Owner<'_>) -> Result<(), BallastError> {
    if owner.info.is_writable() {
        Ok(())
    } else {
        Err(BallastError::NotWritable)
    }
}

/// `refresh_reserve` of the reserve of `side`.
#[must_use]
pub fn refresh_reserve_call<'a>(refresh: &Refresh<'a>, side: Side) -> Call<'a, 6, 8> {
    let reserve = refresh.reserve(side);
    let [pyth, switchboard_price, switchboard_twap, scope_prices] = reserve.oracles;
    Call {
        instruction: encode::refresh_reserve(&RefreshReserveKeys {
            reserve: reserve.reserve.key(),
            lending_market: refresh.lending_market.key(),
            pyth_oracle: oracle(pyth),
            switchboard_price_oracle: oracle(switchboard_price),
            switchboard_twap_oracle: oracle(switchboard_twap),
            scope_prices: oracle(scope_prices),
        }),
        infos: [
            reserve.reserve,
            refresh.lending_market,
            pyth,
            switchboard_price,
            switchboard_twap,
            scope_prices,
        ],
    }
}

/// Refreshes the reserve of `side`: accrues its interest and reads its price.
///
/// # Errors
/// What klend returns: for instance, oracle accounts other than the reserve's.
pub fn refresh_reserve(refresh: &Refresh<'_>, side: Side) -> ProgramResult {
    refresh_reserve_call(refresh, side).invoke()
}

/// `refresh_obligation`, with the reserve of each of the obligation's positions.
///
/// # Errors
/// An error of [`Refresh::positions`].
pub fn refresh_obligation_call<'a>(refresh: &Refresh<'a>) -> Result<Call<'a, 4, 8>, ProgramError> {
    let positions = refresh.positions()?;
    let deposit_reserve = positions.deposit.map(|_| refresh.collateral.reserve);
    let borrow_reserve = positions.borrow.map(|_| refresh.debt.reserve);
    let (third, fourth) = match (deposit_reserve, borrow_reserve) {
        (Some(deposit), Some(borrow)) => (deposit, borrow),
        (Some(reserve), None) | (None, Some(reserve)) => (reserve, refresh.lending_market),
        (None, None) => (refresh.lending_market, refresh.lending_market),
    };
    Ok(Call {
        instruction: encode::refresh_obligation(
            refresh.lending_market.key(),
            refresh.obligation.key(),
            deposit_reserve.map(AccountInfo::key),
            borrow_reserve.map(AccountInfo::key),
        ),
        infos: [refresh.lending_market, refresh.obligation, third, fourth],
    })
}

/// Refreshes the obligation: values its positions at their reserves' prices. klend requires
/// those reserves refreshed in the slot.
///
/// # Errors
/// An error of [`refresh_obligation_call`], or what klend returns.
pub fn refresh_obligation(refresh: &Refresh<'_>) -> ProgramResult {
    refresh_obligation_call(refresh)?.invoke()
}

/// Refreshes both reserves, then the obligation: what klend requires before an operation.
///
/// After an operation, which marks its reserve and the obligation stale, refreshing that
/// reserve and the obligation is enough: the other reserve stays fresh within the slot.
///
/// # Errors
/// As [`refresh_reserve`] and [`refresh_obligation`].
pub fn refresh(refresh: &Refresh<'_>) -> ProgramResult {
    refresh_reserve(refresh, Side::Collateral)?;
    refresh_reserve(refresh, Side::Debt)?;
    refresh_obligation(refresh)
}

/// `deposit_reserve_liquidity_and_obligation_collateral_v2(liquidity_amount)` from the PDA's
/// token account.
#[must_use]
pub fn deposit_call<'a>(
    programs: &Programs<'a>,
    refresh: &Refresh<'a>,
    collateral: &Collateral<'a>,
    owner: &Owner<'a>,
    liquidity_amount: u64,
) -> Call<'a, 17, 16> {
    let reserve = refresh.collateral.reserve;
    Call {
        instruction: encode::deposit_reserve_liquidity_and_obligation_collateral_v2(
            &DepositKeys {
                owner: owner.key(),
                obligation: refresh.obligation.key(),
                lending_market: refresh.lending_market.key(),
                lending_market_authority: collateral.lending_market_authority.key(),
                reserve: reserve.key(),
                reserve_liquidity_mint: collateral.liquidity_mint.key(),
                reserve_liquidity_supply: collateral.liquidity_supply_vault.key(),
                reserve_collateral_mint: collateral.reserve_collateral_mint.key(),
                reserve_destination_deposit_collateral: collateral.reserve_collateral_vault.key(),
                user_source_liquidity: collateral.token_account.key(),
                liquidity_token_program: programs.token.key(),
                farms: farm_keys(&collateral.farm),
            },
            liquidity_amount,
        ),
        infos: [
            owner.info,
            refresh.obligation,
            refresh.lending_market,
            collateral.lending_market_authority,
            reserve,
            collateral.liquidity_mint,
            collateral.liquidity_supply_vault,
            collateral.reserve_collateral_mint,
            collateral.reserve_collateral_vault,
            collateral.token_account,
            programs.klend,
            programs.token,
            programs.token,
            programs.instructions,
            collateral.farm.obligation_farm,
            collateral.farm.reserve_farm,
            programs.farms,
        ],
    }
}

/// Deposits `liquidity_amount` of the collateral token from the PDA's token account to the
/// obligation, the PDA signing. klend requires the reserve and the obligation refreshed in the
/// slot ([`refresh`]).
///
/// # Errors
/// [`BallastError::NotWritable`] if the Ballast account is read-only; what klend returns.
pub fn deposit(
    programs: &Programs<'_>,
    refresh: &Refresh<'_>,
    collateral: &Collateral<'_>,
    owner: &Owner<'_>,
    liquidity_amount: u64,
) -> ProgramResult {
    writable_owner(owner)?;
    deposit_call(programs, refresh, collateral, owner, liquidity_amount).invoke_signed(owner)
}

/// `withdraw_obligation_collateral_and_redeem_reserve_collateral_v2(collateral_amount)` to the
/// PDA's token account.
#[must_use]
pub fn withdraw_call<'a>(
    programs: &Programs<'a>,
    refresh: &Refresh<'a>,
    collateral: &Collateral<'a>,
    owner: &Owner<'a>,
    collateral_amount: u64,
) -> Call<'a, 17, 16> {
    let reserve = refresh.collateral.reserve;
    Call {
        instruction: encode::withdraw_obligation_collateral_and_redeem_reserve_collateral_v2(
            &WithdrawKeys {
                owner: owner.key(),
                obligation: refresh.obligation.key(),
                lending_market: refresh.lending_market.key(),
                lending_market_authority: collateral.lending_market_authority.key(),
                withdraw_reserve: reserve.key(),
                reserve_liquidity_mint: collateral.liquidity_mint.key(),
                reserve_source_collateral: collateral.reserve_collateral_vault.key(),
                reserve_collateral_mint: collateral.reserve_collateral_mint.key(),
                reserve_liquidity_supply: collateral.liquidity_supply_vault.key(),
                user_destination_liquidity: collateral.token_account.key(),
                liquidity_token_program: programs.token.key(),
                farms: farm_keys(&collateral.farm),
            },
            collateral_amount,
        ),
        infos: [
            owner.info,
            refresh.obligation,
            refresh.lending_market,
            collateral.lending_market_authority,
            reserve,
            collateral.liquidity_mint,
            collateral.reserve_collateral_vault,
            collateral.reserve_collateral_mint,
            collateral.liquidity_supply_vault,
            collateral.token_account,
            programs.klend,
            programs.token,
            programs.token,
            programs.instructions,
            collateral.farm.obligation_farm,
            collateral.farm.reserve_farm,
            programs.farms,
        ],
    }
}

/// Withdraws `collateral_amount` of the reserve's collateral tokens from the obligation and
/// redeems them to the PDA's token account, the PDA signing; `u64::MAX` withdraws them all.
/// klend requires the reserve and the obligation refreshed in the slot, with every price check
/// while the obligation has debt. klend closes the obligation if this leaves it no position
/// ([`Refresh::obligation_closed`]).
///
/// # Errors
/// [`BallastError::NotWritable`] if the Ballast account is read-only; what klend returns.
pub fn withdraw(
    programs: &Programs<'_>,
    refresh: &Refresh<'_>,
    collateral: &Collateral<'_>,
    owner: &Owner<'_>,
    collateral_amount: u64,
) -> ProgramResult {
    writable_owner(owner)?;
    withdraw_call(programs, refresh, collateral, owner, collateral_amount).invoke_signed(owner)
}

/// The reserve of the obligation's deposit, which klend takes after a borrow's or a
/// repayment's accounts, as `klend-interface`'s helpers pass it.
fn deposit_reserve<'a>(refresh: &Refresh<'a>) -> Result<Option<&'a AccountInfo>, ProgramError> {
    Ok(refresh
        .positions()?
        .deposit
        .map(|_| refresh.collateral.reserve))
}

/// `borrow_obligation_liquidity_v2(liquidity_amount)` to the PDA's token account.
///
/// # Errors
/// An error of [`Refresh::positions`].
pub fn borrow_call<'a>(
    programs: &Programs<'a>,
    refresh: &Refresh<'a>,
    debt: &Debt<'a>,
    owner: &Owner<'a>,
    liquidity_amount: u64,
) -> Result<Call<'a, 16, 16>, ProgramError> {
    let reserve = refresh.debt.reserve;
    let deposit_reserve = deposit_reserve(refresh)?;
    Ok(Call {
        instruction: encode::borrow_obligation_liquidity_v2(
            &BorrowKeys {
                owner: owner.key(),
                obligation: refresh.obligation.key(),
                lending_market: refresh.lending_market.key(),
                lending_market_authority: debt.lending_market_authority.key(),
                borrow_reserve: reserve.key(),
                borrow_reserve_liquidity_mint: debt.liquidity_mint.key(),
                reserve_source_liquidity: debt.liquidity_supply_vault.key(),
                borrow_reserve_liquidity_fee_receiver: debt.fee_vault.key(),
                user_destination_liquidity: debt.token_account.key(),
                token_program: programs.token.key(),
                farms: farm_keys(&debt.farm),
            },
            liquidity_amount,
            deposit_reserve.map(AccountInfo::key),
        ),
        infos: [
            owner.info,
            refresh.obligation,
            refresh.lending_market,
            debt.lending_market_authority,
            reserve,
            debt.liquidity_mint,
            debt.liquidity_supply_vault,
            debt.fee_vault,
            debt.token_account,
            programs.klend,
            programs.token,
            programs.instructions,
            debt.farm.obligation_farm,
            debt.farm.reserve_farm,
            programs.farms,
            deposit_reserve.unwrap_or(programs.klend),
        ],
    })
}

/// Borrows `liquidity_amount` of the debt token to the PDA's token account, the PDA signing.
/// klend requires the reserves and the obligation refreshed in the slot with every price check,
/// and refuses a borrow beyond the obligation's borrow limit.
///
/// # Errors
/// An error of [`borrow_call`]; what klend returns.
pub fn borrow(
    programs: &Programs<'_>,
    refresh: &Refresh<'_>,
    debt: &Debt<'_>,
    owner: &Owner<'_>,
    liquidity_amount: u64,
) -> ProgramResult {
    borrow_call(programs, refresh, debt, owner, liquidity_amount)?.invoke_signed(owner)
}

/// `repay_obligation_liquidity_v2(liquidity_amount)` from the PDA's token account.
///
/// # Errors
/// An error of [`Refresh::positions`].
pub fn repay_call<'a>(
    programs: &Programs<'a>,
    refresh: &Refresh<'a>,
    debt: &Debt<'a>,
    owner: &Owner<'a>,
    liquidity_amount: u64,
) -> Result<Call<'a, 14, 16>, ProgramError> {
    let reserve = refresh.debt.reserve;
    let deposit_reserve = deposit_reserve(refresh)?;
    Ok(Call {
        instruction: encode::repay_obligation_liquidity_v2(
            &RepayKeys {
                owner: owner.key(),
                obligation: refresh.obligation.key(),
                lending_market: refresh.lending_market.key(),
                repay_reserve: reserve.key(),
                reserve_liquidity_mint: debt.liquidity_mint.key(),
                reserve_destination_liquidity: debt.liquidity_supply_vault.key(),
                user_source_liquidity: debt.token_account.key(),
                token_program: programs.token.key(),
                farms: farm_keys(&debt.farm),
                lending_market_authority: debt.lending_market_authority.key(),
            },
            liquidity_amount,
            deposit_reserve.map(AccountInfo::key),
        ),
        infos: [
            owner.info,
            refresh.obligation,
            refresh.lending_market,
            reserve,
            debt.liquidity_mint,
            debt.liquidity_supply_vault,
            debt.token_account,
            programs.token,
            programs.instructions,
            debt.farm.obligation_farm,
            debt.farm.reserve_farm,
            debt.lending_market_authority,
            programs.farms,
            deposit_reserve.unwrap_or(programs.klend),
        ],
    })
}

/// Repays `liquidity_amount` of the debt from the PDA's token account, the PDA signing;
/// `u64::MAX` repays all of it. klend requires the reserves and the obligation refreshed in the
/// slot, with no price check.
///
/// # Errors
/// An error of [`repay_call`]; what klend returns.
pub fn repay(
    programs: &Programs<'_>,
    refresh: &Refresh<'_>,
    debt: &Debt<'_>,
    owner: &Owner<'_>,
    liquidity_amount: u64,
) -> ProgramResult {
    repay_call(programs, refresh, debt, owner, liquidity_amount)?.invoke_signed(owner)
}

/// `init_user_metadata` of the PDA.
#[must_use]
pub fn init_user_metadata_call<'a>(
    programs: &Programs<'a>,
    open: &Open<'a>,
    owner: &Owner<'a>,
    payer: &Payer<'a>,
) -> Call<'a, 6, 40> {
    Call {
        instruction: encode::init_user_metadata(&InitUserMetadataKeys {
            owner: owner.key(),
            fee_payer: payer.info.key(),
            user_metadata: open.user_metadata.key(),
        }),
        infos: [
            owner.info,
            payer.info,
            open.user_metadata,
            programs.klend,
            open.rent,
            open.system_program,
        ],
    }
}

/// `init_obligation` of the PDA's default obligation in the market.
#[must_use]
pub fn init_obligation_call<'a>(
    open: &Open<'a>,
    owner: &Owner<'a>,
    payer: &Payer<'a>,
) -> Call<'a, 9, 10> {
    Call {
        instruction: encode::init_obligation(&InitObligationKeys {
            owner: owner.key(),
            fee_payer: payer.info.key(),
            obligation: open.obligation.key(),
            lending_market: open.lending_market.key(),
            owner_user_metadata: open.user_metadata.key(),
        }),
        // The two seed accounts of a default obligation are the all-zero key: the System
        // Program's address.
        infos: [
            owner.info,
            payer.info,
            open.obligation,
            open.lending_market,
            open.system_program,
            open.system_program,
            open.user_metadata,
            open.rent,
            open.system_program,
        ],
    }
}

/// `init_obligation_farms_for_reserve` for the reserve of `side`, or `None` if the reserve has
/// no farm for that side.
#[must_use]
pub fn init_obligation_farm_call<'a>(
    programs: &Programs<'a>,
    open: &Open<'a>,
    owner: &Owner<'a>,
    payer: &Payer<'a>,
    side: Side,
) -> Option<Call<'a, 11, 9>> {
    let (reserve, farm) = match side {
        Side::Collateral => (open.collateral_reserve, &open.collateral_farm),
        Side::Debt => (open.debt_reserve, &open.debt_farm),
    };
    farm.present.then(|| Call {
        instruction: encode::init_obligation_farms_for_reserve(
            &InitObligationFarmKeys {
                payer: payer.info.key(),
                owner: owner.key(),
                obligation: open.obligation.key(),
                lending_market_authority: open.lending_market_authority.key(),
                reserve: reserve.key(),
                reserve_farm_state: farm.reserve_farm.key(),
                obligation_farm: farm.obligation_farm.key(),
                lending_market: open.lending_market.key(),
            },
            side.farm_kind(),
        ),
        infos: [
            payer.info,
            owner.info,
            open.obligation,
            open.lending_market_authority,
            reserve,
            farm.reserve_farm,
            farm.obligation_farm,
            open.lending_market,
            programs.farms,
            open.rent,
            open.system_program,
        ],
    })
}

/// Opens the venue: creates the PDA's user metadata and its obligation, the PDA signing, then
/// the obligation's account in each reserve's farm; the payer pays the rent. The instruction
/// then pins [`Open::config`] in the Ballast account.
///
/// # Errors
/// What klend returns: for instance, if an account it creates exists already.
pub fn open(
    programs: &Programs<'_>,
    open: &Open<'_>,
    owner: &Owner<'_>,
    payer: &Payer<'_>,
) -> ProgramResult {
    init_user_metadata_call(programs, open, owner, payer).invoke_signed(owner)?;
    init_obligation_call(open, owner, payer).invoke_signed(owner)?;
    for side in [Side::Collateral, Side::Debt] {
        if let Some(call) = init_obligation_farm_call(programs, open, owner, payer, side) {
            call.invoke()?;
        }
    }
    Ok(())
}

#[cfg(test)]
#[allow(
    clippy::arithmetic_side_effects,
    reason = "offsets into a fixed list of test accounts"
)]
mod tests {
    use bytemuck::Pod;
    use klend_interface::instructions as klend;
    use klend_interface::types::InitObligationArgs;
    use klend_interface::util::writable;

    use super::*;
    use crate::venues::kamino::encode::tests::{ours, theirs};
    use crate::venues::kamino::test_accounts::{
        self as fixture, AUTHORITY, Account, Accounts, JLP, OBLIGATION, PDA, ReserveKeys, USDC,
        USER_METADATA, WALLET, at, their,
    };
    use crate::venues::kamino::{
        FarmKind, JLP_MARKET, JLP_RESERVE, NO_KEY, TOKEN_PROGRAM_ID, USDC_RESERVE,
    };

    /// An amount to deposit, withdraw, borrow or repay.
    const AMOUNT: u64 = 1_234_567;

    /// The accounts of an operation, with `change` made to them.
    fn operation(change: impl FnOnce(&mut Vec<Account>)) -> Accounts {
        let mut accounts = fixture::operation_accounts();
        change(&mut accounts);
        Accounts::new(accounts)
    }

    /// The groups of an operation, checked.
    struct Operation<'a> {
        owner: Owner<'a>,
        programs: Programs<'a>,
        refresh: Refresh<'a>,
        collateral: Collateral<'a>,
        debt: Debt<'a>,
    }

    impl<'a> Operation<'a> {
        /// The groups of `infos`, laid out as `fixture::operation_accounts` lays them out.
        fn of(infos: &'a [AccountInfo]) -> Self {
            let owner = Owner::new(&infos[at::BALLAST]).unwrap();
            let refresh =
                Refresh::new(&infos[at::REFRESH..at::COLLATERAL], &fixture::config()).unwrap();
            Self {
                programs: Programs::new(&infos[at::PROGRAMS..at::REFRESH]).unwrap(),
                collateral: Collateral::new(&infos[at::COLLATERAL..at::DEBT], &refresh, &owner)
                    .unwrap(),
                debt: Debt::new(&infos[at::DEBT..at::END], &refresh, &owner).unwrap(),
                owner,
                refresh,
            }
        }
    }

    /// Where `accounts::Open` starts in `fixture::opening_accounts`.
    const OPEN: usize = 2 + Programs::LEN;

    /// The accounts that open the venue, with `change` made to them.
    fn opening(change: impl FnOnce(&mut Vec<Account>)) -> Accounts {
        let mut accounts = fixture::opening_accounts();
        change(&mut accounts);
        Accounts::new(accounts)
    }

    /// The groups that open the venue, checked.
    struct Opening<'a> {
        payer: Payer<'a>,
        owner: Owner<'a>,
        programs: Programs<'a>,
        open: Open<'a>,
    }

    impl<'a> Opening<'a> {
        /// The groups of `infos`, laid out as `fixture::opening_accounts` lays them out.
        fn of(infos: &'a [AccountInfo]) -> Self {
            Self {
                payer: Payer::new(&infos[0]).unwrap(),
                owner: Owner::new(&infos[1]).unwrap(),
                programs: Programs::new(&infos[2..OPEN]).unwrap(),
                open: Open::new(&infos[OPEN..]).unwrap(),
            }
        }
    }

    /// Makes the reserve of `side` one without a farm, with the klend program in the places of
    /// its farm accounts.
    fn without_farm(accounts: &mut [Account], side: Side) {
        let (reserve, keys, farm) = match side {
            Side::Collateral => (at::REFRESH + 2, &JLP, at::COLLATERAL + 6),
            Side::Debt => (at::REFRESH + 7, &USDC, at::DEBT + 5),
        };
        accounts[reserve] = fixture::reserve(keys, false);
        accounts[farm] = fixture::absent();
        accounts[farm + 1] = fixture::absent();
    }

    /// The farm accounts of `keys` as `klend-interface` takes them, if the reserve has its farm.
    fn their_farms<T: Pod>(keys: &ReserveKeys, farm: bool) -> (Option<T>, Option<T>) {
        (
            farm.then(|| their(keys.obligation_farm)),
            farm.then(|| their(keys.farm)),
        )
    }

    /// Checks what the runtime requires of `call`'s accounts: each of the instruction's places
    /// gets the account at its address (which Pinocchio also checks before it sends), writable
    /// where klend writes it, and a signer only where the PDA or the payer signs.
    fn assert_wired<const ACCOUNTS: usize, const DATA: usize>(call: &Call<'_, ACCOUNTS, DATA>) {
        let metas = call.instruction().accounts();
        assert_eq!(call.infos().len(), metas.len());
        for (info, meta) in call.infos().iter().zip(metas) {
            assert_eq!(info.key(), meta.pubkey);
            assert!(
                !meta.is_writable || info.is_writable(),
                "{:?} is read-only",
                info.key()
            );
            assert!(
                !meta.is_signer || info.key() == &PDA || info.is_signer(),
                "{:?} cannot sign",
                info.key()
            );
        }
    }

    #[test]
    fn the_pda_signs_with_its_accounts_seeds_and_bump() {
        let state = fixture::ballast_state();
        let pda_seeds = PdaSeeds::of(&state);
        let seeds = pda_seeds.seeds();
        let ours: Vec<&[u8]> = seeds.iter().map(|seed| &**seed).collect();
        let mut expected = state.seeds().to_vec();
        expected.push(&[251]);
        assert_eq!(ours, expected);
    }

    #[test]
    fn a_reserve_is_refreshed_with_its_oracles() {
        let pyth = [0x70; 32];
        for with_pyth in [false, true] {
            let accounts = operation(|accounts| {
                if with_pyth {
                    accounts[at::REFRESH + 8] = Account::owned(pyth, [0x7E; 32], vec![0; 8]);
                }
            });
            let operation = Operation::of(accounts.infos());
            for (side, keys) in [(Side::Collateral, &JLP), (Side::Debt, &USDC)] {
                let call = refresh_reserve_call(&operation.refresh, side);
                assert_wired(&call);
                let expected = theirs!(klend::refresh_reserve(klend::RefreshReserveAccounts {
                    reserve: their(keys.reserve),
                    lending_market: their(JLP_MARKET),
                    pyth_oracle: (with_pyth && side == Side::Debt).then(|| their(pyth)),
                    switchboard_price_oracle: None,
                    switchboard_twap_oracle: None,
                    scope_prices: Some(their(keys.scope_prices)),
                }));
                assert_eq!(ours(call.instruction()), expected, "{side:?} {with_pyth}");
            }
            assert!(refresh(&operation.refresh).is_ok());
        }
    }

    #[test]
    fn an_obligation_is_refreshed_with_the_reserves_of_its_positions() {
        for (deposit, borrow) in [(true, true), (true, false), (false, true), (false, false)] {
            let accounts = operation(|accounts| {
                accounts[at::REFRESH + 1] = fixture::obligation(deposit, borrow);
            });
            let operation = Operation::of(accounts.infos());
            let call = refresh_obligation_call(&operation.refresh).unwrap();
            assert_wired(&call);
            let remaining = [(deposit, JLP_RESERVE), (borrow, USDC_RESERVE)]
                .into_iter()
                .filter(|(held, _)| *held)
                .map(|(_, reserve)| writable(their(reserve)))
                .collect();
            let expected = theirs!(klend::refresh_obligation(
                klend::RefreshObligationAccounts {
                    lending_market: their(JLP_MARKET),
                    obligation: their(OBLIGATION),
                },
                remaining,
            ));
            assert_eq!(ours(call.instruction()), expected, "{deposit} {borrow}");
            assert!(refresh_obligation(&operation.refresh).is_ok());
        }
    }

    #[test]
    fn a_deposit_moves_the_pdas_tokens_to_the_collateral_reserve() {
        for farm in [true, false] {
            let accounts = operation(|accounts| {
                if !farm {
                    without_farm(accounts, Side::Collateral);
                }
            });
            let Operation {
                owner,
                programs,
                refresh,
                collateral,
                ..
            } = Operation::of(accounts.infos());
            let call = deposit_call(&programs, &refresh, &collateral, &owner, AMOUNT);
            assert_wired(&call);
            let (obligation_farm_user_state, reserve_farm_state) = their_farms(&JLP, farm);
            let expected = theirs!(
                klend::deposit_reserve_liquidity_and_obligation_collateral_v2(
                    klend::DepositReserveLiquidityAndObligationCollateralV2Accounts {
                        owner: their(PDA),
                        obligation: their(OBLIGATION),
                        lending_market: their(JLP_MARKET),
                        lending_market_authority: their(AUTHORITY),
                        reserve: their(JLP_RESERVE),
                        reserve_liquidity_mint: their(JLP.liquidity_mint),
                        reserve_liquidity_supply: their(JLP.liquidity_supply_vault),
                        reserve_collateral_mint: their(JLP.collateral_mint),
                        reserve_destination_deposit_collateral: their(JLP.collateral_supply_vault),
                        user_source_liquidity: their(JLP.token_account),
                        placeholder_user_destination_collateral: None,
                        liquidity_token_program: their(TOKEN_PROGRAM_ID),
                        obligation_farm_user_state,
                        reserve_farm_state,
                    },
                    AMOUNT,
                )
            );
            assert_eq!(ours(call.instruction()), expected, "farm {farm}");
            assert!(deposit(&programs, &refresh, &collateral, &owner, AMOUNT).is_ok());
        }
    }

    #[test]
    fn a_withdrawal_moves_the_collateral_back_to_the_pdas_tokens() {
        for farm in [true, false] {
            let accounts = operation(|accounts| {
                if !farm {
                    without_farm(accounts, Side::Collateral);
                }
            });
            let Operation {
                owner,
                programs,
                refresh,
                collateral,
                ..
            } = Operation::of(accounts.infos());
            let call = withdraw_call(&programs, &refresh, &collateral, &owner, AMOUNT);
            assert_wired(&call);
            let (obligation_farm_user_state, reserve_farm_state) = their_farms(&JLP, farm);
            let expected = theirs!(
                klend::withdraw_obligation_collateral_and_redeem_reserve_collateral_v2(
                    klend::WithdrawObligationCollateralAndRedeemReserveCollateralV2Accounts {
                        owner: their(PDA),
                        obligation: their(OBLIGATION),
                        lending_market: their(JLP_MARKET),
                        lending_market_authority: their(AUTHORITY),
                        withdraw_reserve: their(JLP_RESERVE),
                        reserve_liquidity_mint: their(JLP.liquidity_mint),
                        reserve_source_collateral: their(JLP.collateral_supply_vault),
                        reserve_collateral_mint: their(JLP.collateral_mint),
                        reserve_liquidity_supply: their(JLP.liquidity_supply_vault),
                        user_destination_liquidity: their(JLP.token_account),
                        placeholder_user_destination_collateral: None,
                        liquidity_token_program: their(TOKEN_PROGRAM_ID),
                        obligation_farm_user_state,
                        reserve_farm_state,
                    },
                    AMOUNT,
                )
            );
            assert_eq!(ours(call.instruction()), expected, "farm {farm}");
            assert!(withdraw(&programs, &refresh, &collateral, &owner, AMOUNT).is_ok());
        }
    }

    #[test]
    fn a_borrow_moves_the_debt_reserves_tokens_to_the_pda() {
        for (farm, deposit) in [(true, true), (true, false), (false, true), (false, false)] {
            let accounts = operation(|accounts| {
                accounts[at::REFRESH + 1] = fixture::obligation(deposit, true);
                if !farm {
                    without_farm(accounts, Side::Debt);
                }
            });
            let Operation {
                owner,
                programs,
                refresh,
                debt,
                ..
            } = Operation::of(accounts.infos());
            let call = borrow_call(&programs, &refresh, &debt, &owner, AMOUNT).unwrap();
            assert_wired(&call);
            let (obligation_farm_user_state, reserve_farm_state) = their_farms(&USDC, farm);
            let remaining = deposit
                .then(|| writable(their(JLP_RESERVE)))
                .into_iter()
                .collect();
            let expected = theirs!(klend::borrow_obligation_liquidity_v2(
                klend::BorrowObligationLiquidityV2Accounts {
                    owner: their(PDA),
                    obligation: their(OBLIGATION),
                    lending_market: their(JLP_MARKET),
                    lending_market_authority: their(AUTHORITY),
                    borrow_reserve: their(USDC_RESERVE),
                    borrow_reserve_liquidity_mint: their(USDC.liquidity_mint),
                    reserve_source_liquidity: their(USDC.liquidity_supply_vault),
                    borrow_reserve_liquidity_fee_receiver: their(USDC.fee_vault),
                    user_destination_liquidity: their(USDC.token_account),
                    referrer_token_state: None,
                    token_program: their(TOKEN_PROGRAM_ID),
                    obligation_farm_user_state,
                    reserve_farm_state,
                },
                AMOUNT,
                remaining,
            ));
            assert_eq!(ours(call.instruction()), expected, "farm {farm} {deposit}");
            assert!(borrow(&programs, &refresh, &debt, &owner, AMOUNT).is_ok());
        }
    }

    #[test]
    fn a_repayment_moves_the_pdas_tokens_to_the_debt_reserve() {
        for (farm, deposit) in [(true, true), (true, false), (false, true), (false, false)] {
            let accounts = operation(|accounts| {
                accounts[at::REFRESH + 1] = fixture::obligation(deposit, true);
                if !farm {
                    without_farm(accounts, Side::Debt);
                }
            });
            let Operation {
                owner,
                programs,
                refresh,
                debt,
                ..
            } = Operation::of(accounts.infos());
            let call = repay_call(&programs, &refresh, &debt, &owner, AMOUNT).unwrap();
            assert_wired(&call);
            let (obligation_farm_user_state, reserve_farm_state) = their_farms(&USDC, farm);
            let remaining = deposit
                .then(|| writable(their(JLP_RESERVE)))
                .into_iter()
                .collect();
            let expected = theirs!(klend::repay_obligation_liquidity_v2(
                klend::RepayObligationLiquidityV2Accounts {
                    owner: their(PDA),
                    obligation: their(OBLIGATION),
                    lending_market: their(JLP_MARKET),
                    repay_reserve: their(USDC_RESERVE),
                    reserve_liquidity_mint: their(USDC.liquidity_mint),
                    reserve_destination_liquidity: their(USDC.liquidity_supply_vault),
                    user_source_liquidity: their(USDC.token_account),
                    token_program: their(TOKEN_PROGRAM_ID),
                    obligation_farm_user_state,
                    reserve_farm_state,
                    lending_market_authority: their(AUTHORITY),
                },
                AMOUNT,
                remaining,
            ));
            assert_eq!(ours(call.instruction()), expected, "farm {farm} {deposit}");
            assert!(repay(&programs, &refresh, &debt, &owner, AMOUNT).is_ok());
        }
    }

    #[test]
    fn a_deposit_and_a_withdrawal_need_the_ballast_account_writable() {
        let accounts = operation(|accounts| accounts[at::BALLAST].writable = false);
        let Operation {
            owner,
            programs,
            refresh,
            collateral,
            debt,
        } = Operation::of(accounts.infos());
        let not_writable = Err(BallastError::NotWritable.into());
        assert_eq!(
            deposit(&programs, &refresh, &collateral, &owner, AMOUNT),
            not_writable
        );
        assert_eq!(
            withdraw(&programs, &refresh, &collateral, &owner, AMOUNT),
            not_writable
        );
        // klend takes the owner read-only to borrow and to repay.
        let borrow_call = borrow_call(&programs, &refresh, &debt, &owner, AMOUNT).unwrap();
        assert_wired(&borrow_call);
        let repay_call = repay_call(&programs, &refresh, &debt, &owner, AMOUNT).unwrap();
        assert_wired(&repay_call);
    }

    #[test]
    fn a_call_is_not_sent_while_an_account_it_passes_is_borrowed() {
        let accounts = operation(|_| {});
        let Operation {
            owner,
            programs,
            refresh,
            collateral,
            ..
        } = Operation::of(accounts.infos());
        let held = refresh.obligation.try_borrow_data().unwrap();
        assert_eq!(
            deposit(&programs, &refresh, &collateral, &owner, AMOUNT),
            Err(ProgramError::AccountBorrowFailed)
        );
        drop(held);
        assert!(deposit(&programs, &refresh, &collateral, &owner, AMOUNT).is_ok());
    }

    #[test]
    fn opening_creates_the_pdas_accounts_in_the_market() {
        let accounts = opening(|_| {});
        let Opening {
            payer,
            owner,
            programs,
            open: accounts_to_open,
        } = Opening::of(accounts.infos());
        let user_metadata = init_user_metadata_call(&programs, &accounts_to_open, &owner, &payer);
        assert_wired(&user_metadata);
        let expected = theirs!(klend::init_user_metadata(
            klend::InitUserMetadataAccounts {
                owner: their(PDA),
                fee_payer: their(WALLET),
                user_metadata: their(USER_METADATA),
                referrer_user_metadata: None,
            },
            their(NO_KEY),
        ));
        assert_eq!(ours(user_metadata.instruction()), expected);
        let obligation = init_obligation_call(&accounts_to_open, &owner, &payer);
        assert_wired(&obligation);
        let expected = theirs!(klend::init_obligation(
            klend::InitObligationAccounts {
                obligation_owner: their(PDA),
                fee_payer: their(WALLET),
                obligation: their(OBLIGATION),
                lending_market: their(JLP_MARKET),
                seed1_account: their(NO_KEY),
                seed2_account: their(NO_KEY),
                owner_user_metadata: their(USER_METADATA),
            },
            InitObligationArgs { tag: 0, id: 0 },
        ));
        assert_eq!(ours(obligation.instruction()), expected);
        for (side, keys, kind) in [
            (Side::Collateral, &JLP, FarmKind::Collateral),
            (Side::Debt, &USDC, FarmKind::Debt),
        ] {
            let farm =
                init_obligation_farm_call(&programs, &accounts_to_open, &owner, &payer, side)
                    .unwrap();
            assert_wired(&farm);
            let expected = theirs!(klend::init_obligation_farms_for_reserve(
                klend::InitObligationFarmsForReserveAccounts {
                    payer: their(WALLET),
                    owner: their(PDA),
                    obligation: their(OBLIGATION),
                    lending_market_authority: their(AUTHORITY),
                    reserve: their(keys.reserve),
                    reserve_farm_state: their(keys.farm),
                    obligation_farm: their(keys.obligation_farm),
                    lending_market: their(JLP_MARKET),
                },
                kind as u8,
            ));
            assert_eq!(ours(farm.instruction()), expected, "{side:?}");
        }
        assert!(open(&programs, &accounts_to_open, &owner, &payer).is_ok());
    }

    #[test]
    fn a_reserve_without_a_farm_has_no_farm_account_to_open() {
        let accounts = opening(|accounts| {
            accounts[OPEN + 5] = fixture::reserve(&USDC, false);
            accounts[OPEN + 6] = fixture::absent();
            accounts[OPEN + 7] = fixture::absent();
        });
        let Opening {
            payer,
            owner,
            programs,
            open: accounts_to_open,
        } = Opening::of(accounts.infos());
        let farm_call =
            |side| init_obligation_farm_call(&programs, &accounts_to_open, &owner, &payer, side);
        assert!(farm_call(Side::Collateral).is_some());
        assert!(farm_call(Side::Debt).is_none());
        assert!(open(&programs, &accounts_to_open, &owner, &payer).is_ok());
    }
}
