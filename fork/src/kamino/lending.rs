//! Accounts that borrow in Kamino's JLP market: an obligation that deposits JLP and
//! borrows USDC, as a plain account does without Ballast, and its liquidation, which
//! anyone may do.
//!
//! Each operation is one transaction of the v2 instructions Kamino's SDK sends: a
//! refresh of each reserve involved and of the obligation, which Kamino requires in the
//! same slot, then the operation. A reserve's vaults, collateral mint and farms are read
//! from the reserve: the JLP market's reserves store vaults other than the PDAs that
//! klend-interface's helpers derive.

use klend_interface::{
    KLEND_PROGRAM_ID, ObligationInfo, ReserveInfo, from_account_data,
    helpers::{init_obligation, init_user},
    instructions::{
        borrow::{BorrowObligationLiquidityV2Accounts, borrow_obligation_liquidity_v2},
        deposit::{
            DepositReserveLiquidityAndObligationCollateralV2Accounts,
            deposit_reserve_liquidity_and_obligation_collateral_v2,
        },
        liquidate::{
            LiquidateObligationAndRedeemReserveCollateralV2Accounts,
            liquidate_obligation_and_redeem_reserve_collateral_v2,
        },
        obligation::{InitObligationFarmsForReserveAccounts, init_obligation_farms_for_reserve},
        refresh::{RefreshObligationAccounts, refresh_obligation},
        repay::{RepayObligationLiquidityV2Accounts, repay_obligation_liquidity_v2},
    },
    pda,
    state::Obligation,
    util::writable,
};
use solana_instruction_v2::AccountMeta as AccountMetaV2;

use super::{Kamino, KaminoReserve, Key, decode_reserve, layout, to_address, to_key};
use crate::{Address, ForkError, Instruction, Keypair, Receipt, Signer as _};

/// The JLP market's name in `fork/accounts.toml`.
const MARKET: &str = "kamino.jlp_market";
/// The obligation Kamino gives an owner by default: tag 0, id 0, no seed accounts.
const TAG: u8 = 0;
const ID: u8 = 0;
/// Kamino's scaled fractions (`_sf`) are values times 2^60.
const SF_ONE: u128 = 1 << 60;

/// An obligation in Kamino's JLP market: see [`Kamino::open_obligation`].
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub struct KaminoObligation {
    /// The obligation account.
    pub address: Address,
    /// Its owner, who signs its deposits and borrows.
    pub owner: Address,
}

/// An obligation's position as Kamino values it at a refresh. Values are dollars scaled by
/// 2^60, as Kamino keeps them.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct ObligationHealth {
    /// What its collateral is worth.
    pub collateral_value_sf: u128,
    /// What its debt is worth, weighted by the borrow factors of what it owes: the value
    /// Kamino holds against the two limits below.
    pub debt_value_sf: u128,
    /// The debt value up to which it may borrow: each collateral's value times its
    /// loan-to-value ratio.
    pub borrow_limit_sf: u128,
    /// The debt value from which anyone may liquidate it: each collateral's value times
    /// its liquidation threshold.
    pub liquidation_limit_sf: u128,
    /// The USDC it owes, interest included, in USDC's smallest unit, rounded up.
    pub usdc_debt: u64,
}

impl ObligationHealth {
    /// Whether its loan-to-value lets anyone liquidate it: it owes something, and its
    /// debt value has reached the liquidation limit (Kamino's `check_liquidate_obligation`).
    #[must_use]
    pub const fn is_liquidatable(&self) -> bool {
        self.debt_value_sf > 0 && self.debt_value_sf >= self.liquidation_limit_sf
    }

    fn of(state: &Obligation, usdc_reserve: Key) -> Result<Self, ForkError> {
        let owed_sf = state
            .borrows
            .iter()
            .filter(|borrow| borrow.borrow_reserve == usdc_reserve)
            .try_fold(0_u128, |sum, borrow| {
                sum.checked_add(u128::from(borrow.borrowed_amount_sf))
            })
            .ok_or_else(|| ForkError::OutOfRange("the obligation's USDC debt".to_owned()))?;
        let usdc_debt = u64::try_from(owed_sf.div_ceil(SF_ONE))
            .map_err(|_| ForkError::OutOfRange("the obligation's USDC debt".to_owned()))?;
        Ok(Self {
            collateral_value_sf: u128::from(state.deposited_value_sf),
            debt_value_sf: u128::from(state.borrow_factor_adjusted_debt_value_sf),
            borrow_limit_sf: u128::from(state.allowed_borrow_value_sf),
            liquidation_limit_sf: u128::from(state.unhealthy_borrow_value_sf),
            usdc_debt,
        })
    }
}

/// What a liquidation did.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Liquidation {
    /// The USDC the liquidator repaid, in its smallest unit.
    pub repaid: u64,
    /// The JLP the liquidator received, in its smallest unit: the repaid debt's worth plus
    /// the liquidation bonus, less Kamino's share of the bonus.
    pub received: u64,
    /// The transaction.
    pub receipt: Receipt,
}

/// What instructions on a reserve name, as the reserve records it.
struct ReserveKeys {
    info: ReserveInfo,
    supply_vault: Key,
    fee_vault: Key,
    collateral_mint: Key,
    collateral_supply: Key,
    /// The farm that rewards deposits, if the reserve has one.
    collateral_farm: Option<Key>,
    /// The farm that rewards borrows, if the reserve has one.
    debt_farm: Option<Key>,
}

impl ReserveKeys {
    fn market_authority(&self) -> Key {
        pda::lending_market_authority(&KLEND_PROGRAM_ID, &self.info.lending_market).0
    }

    fn liquidity_mint(&self) -> Address {
        to_address(self.info.liquidity_mint)
    }
}

/// The farms of a reserve an obligation takes part in (Kamino's farm modes).
#[derive(Clone, Copy)]
#[repr(u8)]
enum Farm {
    Collateral = 0,
    Debt = 1,
}

impl Kamino<'_> {
    /// Opens a Kamino account for `owner` in the JLP market, ready to deposit JLP and
    /// borrow USDC: its user metadata, its obligation (Kamino's default one: tag 0, id 0)
    /// and the obligation's accounts in the JLP collateral farm and the USDC debt farm.
    /// The fork's payer pays the rent.
    ///
    /// # Errors
    ///
    /// [`ForkError::Layout`] if a reserve is not what Kamino's interface reads, and
    /// [`ForkError::Transaction`] if Kamino refuses, as it does for an owner that has
    /// opened one already.
    pub fn open_obligation(&mut self, owner: &Keypair) -> Result<KaminoObligation, ForkError> {
        let market = self.market()?;
        let owner_key = to_key(owner.pubkey());
        let payer = to_key(self.fork.payer());
        let no_seed = Key::default();
        let (obligation, _) = pda::obligation(
            &KLEND_PROGRAM_ID,
            TAG,
            ID,
            &owner_key,
            &market,
            &no_seed,
            &no_seed,
        );
        let opened = KaminoObligation {
            address: to_address(obligation),
            owner: owner.pubkey(),
        };

        let mut instructions = init_user(owner_key, payer, no_seed, None);
        instructions.extend(init_obligation(
            owner_key, payer, market, TAG, ID, no_seed, no_seed,
        ));
        for (reserve, farm) in [
            (KaminoReserve::Jlp, Farm::Collateral),
            (KaminoReserve::Usdc, Farm::Debt),
        ] {
            let keys = self.reserve_keys(reserve)?;
            let farm_state = match farm {
                Farm::Collateral => keys.collateral_farm,
                Farm::Debt => keys.debt_farm,
            };
            if let Some(farm_state) = farm_state {
                instructions.push(init_obligation_farms_for_reserve(
                    InitObligationFarmsForReserveAccounts {
                        payer,
                        owner: owner_key,
                        obligation,
                        lending_market_authority: keys.market_authority(),
                        reserve: keys.info.address,
                        reserve_farm_state: farm_state,
                        obligation_farm: pda::farms_user_state(&farm_state, &obligation).0,
                        lending_market: market,
                    },
                    farm as u8,
                ));
            }
        }
        let instructions = self.klend_all(instructions)?;
        self.fork.send_signed(&instructions, &[owner])?;
        Ok(opened)
    }

    /// The obligation at `address`, which must be in the JLP market: for obligations this
    /// harness did not open, such as Ballast's.
    ///
    /// # Errors
    ///
    /// [`ForkError::Layout`] if there is no obligation of the JLP market at `address`.
    pub fn obligation(&self, address: Address) -> Result<KaminoObligation, ForkError> {
        let name = address.to_string();
        let account = self
            .fork
            .account(&address)
            .ok_or_else(|| layout(&name, "the obligation does not exist"))?;
        if account.owner != self.fork.address("klend")? {
            return Err(layout(&name, "not owned by Kamino Lend"));
        }
        let state =
            from_account_data::<Obligation>(&account.data).map_err(|error| layout(&name, error))?;
        if state.lending_market != self.market()? {
            return Err(layout(&name, "an obligation of another market"));
        }
        Ok(KaminoObligation {
            address,
            owner: to_address(state.owner),
        })
    }

    /// Deposits `amount` of JLP, in its smallest unit, from the owner's associated token
    /// account as the obligation's collateral.
    ///
    /// # Errors
    ///
    /// [`ForkError::Layout`] if the obligation or a reserve is not what Kamino's
    /// interface reads, and [`ForkError::Transaction`] if Kamino refuses.
    pub fn deposit(
        &mut self,
        obligation: &KaminoObligation,
        owner: &Keypair,
        amount: u64,
    ) -> Result<Receipt, ForkError> {
        let jlp = self.reserve_keys(KaminoReserve::Jlp)?;
        let source = self
            .fork
            .token_account(&owner.pubkey(), &jlp.liquidity_mint())?;
        let accounts = DepositReserveLiquidityAndObligationCollateralV2Accounts {
            owner: to_key(owner.pubkey()),
            obligation: to_key(obligation.address),
            lending_market: jlp.info.lending_market,
            lending_market_authority: jlp.market_authority(),
            reserve: jlp.info.address,
            reserve_liquidity_mint: jlp.info.liquidity_mint,
            reserve_liquidity_supply: jlp.supply_vault,
            reserve_collateral_mint: jlp.collateral_mint,
            reserve_destination_deposit_collateral: jlp.collateral_supply,
            user_source_liquidity: to_key(source),
            placeholder_user_destination_collateral: None,
            liquidity_token_program: jlp.info.liquidity_token_program,
            obligation_farm_user_state: farm_user_state(jlp.collateral_farm, obligation),
            reserve_farm_state: jlp.collateral_farm,
        };
        self.operate(obligation, &[&jlp], owner, |_| {
            deposit_reserve_liquidity_and_obligation_collateral_v2(accounts, amount)
        })
    }

    /// Borrows `amount` of USDC, in its smallest unit, into the owner's associated token
    /// account, which is created if missing.
    ///
    /// # Errors
    ///
    /// As [`Kamino::deposit`]. Kamino refuses a borrow beyond the borrow limit, and any
    /// borrow while a price involved fails one of its [`PriceChecks`](super::PriceChecks).
    pub fn borrow(
        &mut self,
        obligation: &KaminoObligation,
        owner: &Keypair,
        amount: u64,
    ) -> Result<Receipt, ForkError> {
        let usdc = self.reserve_keys(KaminoReserve::Usdc)?;
        let destination = self
            .fork
            .ensure_token_account(&owner.pubkey(), &usdc.liquidity_mint())?;
        let accounts = BorrowObligationLiquidityV2Accounts {
            owner: to_key(owner.pubkey()),
            obligation: to_key(obligation.address),
            lending_market: usdc.info.lending_market,
            lending_market_authority: usdc.market_authority(),
            borrow_reserve: usdc.info.address,
            borrow_reserve_liquidity_mint: usdc.info.liquidity_mint,
            reserve_source_liquidity: usdc.supply_vault,
            borrow_reserve_liquidity_fee_receiver: usdc.fee_vault,
            user_destination_liquidity: to_key(destination),
            referrer_token_state: None,
            token_program: usdc.info.liquidity_token_program,
            obligation_farm_user_state: farm_user_state(usdc.debt_farm, obligation),
            reserve_farm_state: usdc.debt_farm,
        };
        self.operate(obligation, &[&usdc], owner, |info| {
            borrow_obligation_liquidity_v2(accounts, amount, deposit_reserves(info))
        })
    }

    /// Repays `amount` of the obligation's USDC debt, in its smallest unit, from
    /// `payer`'s associated token account. The payer need not be the owner.
    ///
    /// # Errors
    ///
    /// As [`Kamino::deposit`].
    pub fn repay(
        &mut self,
        obligation: &KaminoObligation,
        payer: &Keypair,
        amount: u64,
    ) -> Result<Receipt, ForkError> {
        let usdc = self.reserve_keys(KaminoReserve::Usdc)?;
        let source = self
            .fork
            .token_account(&payer.pubkey(), &usdc.liquidity_mint())?;
        let accounts = RepayObligationLiquidityV2Accounts {
            owner: to_key(payer.pubkey()),
            obligation: to_key(obligation.address),
            lending_market: usdc.info.lending_market,
            repay_reserve: usdc.info.address,
            reserve_liquidity_mint: usdc.info.liquidity_mint,
            reserve_destination_liquidity: usdc.supply_vault,
            user_source_liquidity: to_key(source),
            token_program: usdc.info.liquidity_token_program,
            obligation_farm_user_state: farm_user_state(usdc.debt_farm, obligation),
            reserve_farm_state: usdc.debt_farm,
            lending_market_authority: usdc.market_authority(),
        };
        self.operate(obligation, &[&usdc], payer, |info| {
            repay_obligation_liquidity_v2(accounts, amount, deposit_reserves(info))
        })
    }

    /// The obligation's position as Kamino would value it at a refresh now, at the
    /// prices it would read now. The fork is left as it was.
    ///
    /// # Errors
    ///
    /// As [`Kamino::deposit`].
    pub fn health(&self, obligation: &KaminoObligation) -> Result<ObligationHealth, ForkError> {
        let name = obligation.address.to_string();
        let info = self.obligation_info(obligation)?;
        let refreshes = self.refreshes(&info, &[])?;
        let (_, accounts) = self.fork.simulate_accounts(&refreshes)?;
        let (_, account) = accounts
            .into_iter()
            .find(|(address, _)| *address == obligation.address)
            .ok_or_else(|| layout(&name, "the refresh does not write it"))?;
        let state =
            from_account_data::<Obligation>(&account.data).map_err(|error| layout(&name, error))?;
        let usdc = to_key(self.fork.address(KaminoReserve::Usdc.name())?);
        ObligationHealth::of(state, usdc)
    }

    /// Liquidates part of the obligation, which anyone may do once its debt value reaches
    /// the liquidation limit: `liquidator` repays up to `max_repay` of its USDC debt, in
    /// USDC's smallest unit, and receives JLP for it. Kamino caps the repayment (the
    /// market's close factor) and sets the bonus.
    ///
    /// The USDC comes from the liquidator's associated token account. Its JLP account,
    /// and the one Kamino passes the JLP reserve's collateral tokens through, are created
    /// if missing.
    ///
    /// # Errors
    ///
    /// As [`Kamino::deposit`], and [`ForkError::Unexpected`] if the liquidator's balances
    /// move the wrong way.
    pub fn liquidate(
        &mut self,
        obligation: &KaminoObligation,
        liquidator: &Keypair,
        max_repay: u64,
    ) -> Result<Liquidation, ForkError> {
        let usdc = self.reserve_keys(KaminoReserve::Usdc)?;
        let jlp = self.reserve_keys(KaminoReserve::Jlp)?;
        let who = liquidator.pubkey();
        let source = self.fork.token_account(&who, &usdc.liquidity_mint())?;
        let collateral = self
            .fork
            .ensure_token_account(&who, &to_address(jlp.collateral_mint))?;
        let destination = self
            .fork
            .ensure_token_account(&who, &jlp.liquidity_mint())?;
        let balances = |kamino: &Self| -> Result<(u64, u64), ForkError> {
            Ok((
                kamino.fork.token_balance(&who, &usdc.liquidity_mint())?,
                kamino.fork.token_balance(&who, &jlp.liquidity_mint())?,
            ))
        };
        let (usdc_before, jlp_before) = balances(self)?;

        let accounts = LiquidateObligationAndRedeemReserveCollateralV2Accounts {
            liquidator: to_key(who),
            obligation: to_key(obligation.address),
            lending_market: usdc.info.lending_market,
            lending_market_authority: usdc.market_authority(),
            repay_reserve: usdc.info.address,
            repay_reserve_liquidity_mint: usdc.info.liquidity_mint,
            repay_reserve_liquidity_supply: usdc.supply_vault,
            withdraw_reserve: jlp.info.address,
            withdraw_reserve_liquidity_mint: jlp.info.liquidity_mint,
            withdraw_reserve_collateral_mint: jlp.collateral_mint,
            withdraw_reserve_collateral_supply: jlp.collateral_supply,
            withdraw_reserve_liquidity_supply: jlp.supply_vault,
            withdraw_reserve_liquidity_fee_receiver: jlp.fee_vault,
            user_source_liquidity: to_key(source),
            user_destination_collateral: to_key(collateral),
            user_destination_liquidity: to_key(destination),
            repay_liquidity_token_program: usdc.info.liquidity_token_program,
            withdraw_liquidity_token_program: jlp.info.liquidity_token_program,
            collateral_obligation_farm_user_state: farm_user_state(jlp.collateral_farm, obligation),
            collateral_reserve_farm_state: jlp.collateral_farm,
            debt_obligation_farm_user_state: farm_user_state(usdc.debt_farm, obligation),
            debt_reserve_farm_state: usdc.debt_farm,
        };
        let receipt = self.operate(obligation, &[&usdc, &jlp], liquidator, |info| {
            // No minimum to receive and no override of the obligation's liquidation
            // threshold.
            liquidate_obligation_and_redeem_reserve_collateral_v2(
                accounts,
                max_repay,
                0,
                0,
                position_reserves(info),
            )
        })?;

        let (usdc_after, jlp_after) = balances(self)?;
        let repaid = usdc_before.checked_sub(usdc_after).ok_or_else(|| {
            ForkError::Unexpected(format!(
                "the liquidator's USDC rose from {usdc_before} to {usdc_after}"
            ))
        })?;
        let received = jlp_after.checked_sub(jlp_before).ok_or_else(|| {
            ForkError::Unexpected(format!(
                "the liquidator's JLP fell from {jlp_before} to {jlp_after}"
            ))
        })?;
        Ok(Liquidation {
            repaid,
            received,
            receipt,
        })
    }

    /// Sends one transaction: the refreshes Kamino needs for the obligation and the
    /// reserves `touched`, then `operation`, built from the obligation's positions.
    fn operate(
        &mut self,
        obligation: &KaminoObligation,
        touched: &[&ReserveKeys],
        signer: &Keypair,
        operation: impl FnOnce(&ObligationInfo) -> solana_instruction_v2::Instruction,
    ) -> Result<Receipt, ForkError> {
        let info = self.obligation_info(obligation)?;
        let mut instructions = self.refreshes(&info, touched)?;
        instructions.push(self.klend(operation(&info))?);
        self.fork.send_signed(&instructions, &[signer])
    }

    /// What Kamino needs in the same slot before an operation on an obligation: a refresh
    /// of each reserve the obligation uses or the operation touches, then of the
    /// obligation.
    fn refreshes(
        &self,
        info: &ObligationInfo,
        touched: &[&ReserveKeys],
    ) -> Result<Vec<Instruction>, ForkError> {
        let mut reserves: Vec<Key> = Vec::new();
        let used = info.deposit_reserves.iter().chain(&info.borrow_reserves);
        for reserve in used
            .copied()
            .chain(touched.iter().map(|keys| keys.info.address))
        {
            if !reserves.contains(&reserve) {
                reserves.push(reserve);
            }
        }
        let mut instructions = reserves
            .into_iter()
            .map(|reserve| self.refresh_reserve(to_address(reserve)))
            .collect::<Result<Vec<_>, ForkError>>()?;
        instructions.push(self.klend(refresh_obligation(
            RefreshObligationAccounts {
                lending_market: self.market()?,
                obligation: info.address,
            },
            position_reserves(info),
        ))?);
        Ok(instructions)
    }

    /// The reserves of an obligation's positions, checked to be one of the JLP market's.
    fn obligation_info(&self, obligation: &KaminoObligation) -> Result<ObligationInfo, ForkError> {
        let name = obligation.address.to_string();
        let checked = self.obligation(obligation.address)?;
        if checked != *obligation {
            return Err(layout(&name, "the obligation has another owner"));
        }
        let account = self
            .fork
            .account(&obligation.address)
            .ok_or_else(|| layout(&name, "the obligation does not exist"))?;
        let info = ObligationInfo::from_account_data(to_key(obligation.address), &account.data)
            .map_err(|error| layout(&name, error))?;
        if info.referrer.is_some() {
            // Its refreshes would need the referrer's token accounts.
            return Err(ForkError::Unsupported(format!(
                "the obligation {name} has a referrer"
            )));
        }
        Ok(info)
    }

    /// The accounts and farms of one of the JLP market's reserves.
    fn reserve_keys(&self, reserve: KaminoReserve) -> Result<ReserveKeys, ForkError> {
        let address = self.fork.address(reserve.name())?;
        let account = self.reserve_account(reserve)?;
        let state = decode_reserve(reserve.name(), &account)?;
        if state.lending_market != self.market()? {
            return Err(layout(reserve.name(), "a reserve of another market"));
        }
        let info = ReserveInfo::from_account_data(to_key(address), &account.data)
            .map_err(|error| layout(reserve.name(), error))?;
        let farm = |key: Key| (key != Key::default()).then_some(key);
        Ok(ReserveKeys {
            info,
            supply_vault: state.liquidity.supply_vault,
            fee_vault: state.liquidity.fee_vault,
            collateral_mint: state.collateral.mint_pubkey,
            collateral_supply: state.collateral.supply_vault,
            collateral_farm: farm(state.farm_collateral),
            debt_farm: farm(state.farm_debt),
        })
    }

    fn market(&self) -> Result<Key, ForkError> {
        Ok(to_key(self.fork.address(MARKET)?))
    }

    fn klend_all(
        &self,
        instructions: Vec<solana_instruction_v2::Instruction>,
    ) -> Result<Vec<Instruction>, ForkError> {
        instructions
            .into_iter()
            .map(|instruction| self.klend(instruction))
            .collect()
    }
}

/// The obligation's account in a reserve's farm, if the reserve has that farm.
fn farm_user_state(farm: Option<Key>, obligation: &KaminoObligation) -> Option<Key> {
    farm.map(|farm| pda::farms_user_state(&farm, &to_key(obligation.address)).0)
}

/// The reserves of the obligation's deposits, as borrows and repayments take them.
fn deposit_reserves(info: &ObligationInfo) -> Vec<AccountMetaV2> {
    info.deposit_reserves
        .iter()
        .copied()
        .map(writable)
        .collect()
}

/// The reserves of the obligation's deposits then borrows, as refreshes and liquidations
/// take them.
fn position_reserves(info: &ObligationInfo) -> Vec<AccountMetaV2> {
    info.deposit_reserves
        .iter()
        .chain(&info.borrow_reserves)
        .copied()
        .map(writable)
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn health(debt_value_sf: u128, liquidation_limit_sf: u128) -> ObligationHealth {
        ObligationHealth {
            collateral_value_sf: 100 * SF_ONE,
            debt_value_sf,
            borrow_limit_sf: 80 * SF_ONE,
            liquidation_limit_sf,
            usdc_debt: 0,
        }
    }

    #[test]
    fn an_obligation_is_liquidatable_from_its_liquidation_limit_on() {
        let limit = 85 * SF_ONE;
        assert!(!health(limit - 1, limit).is_liquidatable());
        assert!(health(limit, limit).is_liquidatable());
        assert!(health(limit + 1, limit).is_liquidatable());
    }

    #[test]
    fn an_obligation_without_debt_is_never_liquidatable() {
        assert!(!health(0, 0).is_liquidatable());
        assert!(!health(0, 85 * SF_ONE).is_liquidatable());
    }
}
