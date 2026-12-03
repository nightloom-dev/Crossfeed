//! The Phoenix instructions its SDK does not build: the withdraw queue's crank and the two
//! perp liquidations.
//!
//! Account orders and arguments are those of Phoenix Eternal's IDL, which Phoenix publishes
//! in the program's metadata account; discriminants are the SDK's. Arguments are Borsh:
//! integers little-endian, a vector prefixed by its length as a `u32`, a bool one byte.

use phoenix_rise_ix::PhoenixInstruction;

use crate::{AccountMeta, Address, Instruction};

/// The seed of Phoenix's log authority, the program address that emits its events.
const LOG_AUTHORITY_SEED: &[u8] = b"log";

/// Phoenix's accounts that most of its instructions name.
pub(super) struct Exchange {
    /// Phoenix Eternal.
    pub program: Address,
    pub global_config: Address,
    pub perp_asset_map: Address,
    pub global_trader_index: Address,
    pub active_trader_buffer: Address,
}

impl Exchange {
    /// The accounts every Phoenix instruction opens with: the program, which it logs to
    /// show that it is the one invoked, its log authority, and its global configuration.
    fn preamble(&self) -> Vec<AccountMeta> {
        vec![
            AccountMeta::new_readonly(self.program, false),
            AccountMeta::new_readonly(log_authority(&self.program), false),
            AccountMeta::new(self.global_config, false),
        ]
    }

    fn instruction(
        &self,
        kind: PhoenixInstruction,
        accounts: Vec<AccountMeta>,
        args: &[u8],
    ) -> Instruction {
        let mut data = kind.discriminant().to_vec();
        data.extend_from_slice(args);
        Instruction {
            program_id: self.program,
            accounts,
            data,
        }
    }
}

/// Phoenix's log authority under `program`.
pub(super) fn log_authority(program: &Address) -> Address {
    Address::find_program_address(&[LOG_AUTHORITY_SEED], program).0
}

/// What `ConsumeWithdrawQueue` names besides Phoenix's shared accounts.
pub(super) struct Crank {
    pub global_vault: Address,
    pub withdraw_queue: Address,
    pub token_program: Address,
    /// The wallet the queued request pays: the trader's authority.
    pub wallet: Address,
    /// Its token account for Phoenix's collateral token.
    pub destination: Address,
    /// The trader account whose request it is.
    pub trader: Address,
}

/// `ConsumeWithdrawQueue`: Phoenix's permissionless crank, which pays a queued withdrawal
/// if its withdrawal budget allows. It takes no arguments.
pub(super) fn consume_withdraw_queue(exchange: &Exchange, crank: &Crank) -> Instruction {
    let mut accounts = exchange.preamble();
    accounts.extend([
        AccountMeta::new(exchange.perp_asset_map, false),
        AccountMeta::new(crank.global_vault, false),
        AccountMeta::new(exchange.global_trader_index, false),
        AccountMeta::new(exchange.active_trader_buffer, false),
        AccountMeta::new(crank.withdraw_queue, false),
        AccountMeta::new_readonly(crank.token_program, false),
        AccountMeta::new_readonly(crank.wallet, false),
        AccountMeta::new(crank.destination, false),
        AccountMeta::new(crank.trader, false),
    ]);
    exchange.instruction(PhoenixInstruction::ConsumeWithdrawQueue, accounts, &[])
}

/// A market's two accounts that matching writes.
pub(super) struct Book {
    pub orderbook: Address,
    pub splines: Address,
}

/// `LiquidateViaMarketOrder`: `liquidator` closes up to `base_lots` of `trader`'s position
/// in the market of `book` by an immediate-or-cancel order at prices no worse than
/// `limit_ticks`.
pub(super) fn liquidate_via_market_order(
    exchange: &Exchange,
    liquidator: Address,
    trader: Address,
    book: &Book,
    base_lots: u64,
    limit_ticks: u64,
) -> Instruction {
    let mut accounts = exchange.preamble();
    accounts.extend([
        AccountMeta::new_readonly(liquidator, true),
        // The trader liquidated, then the trader whose risk Phoenix checks: the same.
        AccountMeta::new(trader, false),
        AccountMeta::new(trader, false),
        AccountMeta::new(exchange.perp_asset_map, false),
        AccountMeta::new(exchange.global_trader_index, false),
        AccountMeta::new(exchange.active_trader_buffer, false),
        AccountMeta::new(book.orderbook, false),
        AccountMeta::new(book.splines, false),
    ]);
    let mut args = Vec::with_capacity(LIQUIDATION_PARAMS_LEN);
    // `LiquidationParams`: an asset mint, which a perp has none of, then the size, the
    // price, and whether to fill all of it or nothing.
    args.extend_from_slice(&[0; 32]);
    args.extend_from_slice(&base_lots.to_le_bytes());
    args.extend_from_slice(&limit_ticks.to_le_bytes());
    args.push(u8::from(false));
    exchange.instruction(PhoenixInstruction::LiquidateViaMarketOrder, accounts, &args)
}

const LIQUIDATION_PARAMS_LEN: usize = 32 + 8 + 8 + 1;

/// `LiquidationTransfer` of one position: `liquidator_account` takes over up to
/// `base_lots` of `trader`'s position in the asset `asset_id`.
pub(super) fn liquidation_transfer(
    exchange: &Exchange,
    liquidator: Address,
    liquidator_account: Address,
    trader: Address,
    asset_id: u64,
    base_lots: u64,
) -> Instruction {
    let mut accounts = exchange.preamble();
    accounts.extend([
        AccountMeta::new(exchange.perp_asset_map, false),
        AccountMeta::new_readonly(liquidator, true),
        AccountMeta::new(liquidator_account, false),
        AccountMeta::new(trader, false),
        AccountMeta::new(exchange.global_trader_index, false),
        AccountMeta::new(exchange.active_trader_buffer, false),
    ]);
    let mut args = Vec::with_capacity(TRANSFER_PARAMS_LEN);
    // `LiquidationTransferParams`: transfer requests of an asset id and a size each, then
    // whether to execute all transfers, left unset.
    args.extend_from_slice(&1_u32.to_le_bytes());
    args.extend_from_slice(&asset_id.to_le_bytes());
    args.extend_from_slice(&base_lots.to_le_bytes());
    args.push(u8::from(false));
    exchange.instruction(PhoenixInstruction::LiquidationTransfer, accounts, &args)
}

const TRANSFER_PARAMS_LEN: usize = 4 + 8 + 8 + 1;

#[cfg(test)]
mod tests {
    use phoenix_rise_ix::constants::{
        PROD_PHOENIX_GLOBAL_CONFIGURATION, PROD_PHOENIX_LOG_AUTHORITY, PROD_PHOENIX_PROGRAM_ID,
    };

    use super::*;

    fn exchange() -> Exchange {
        Exchange {
            program: PROD_PHOENIX_PROGRAM_ID,
            global_config: PROD_PHOENIX_GLOBAL_CONFIGURATION,
            perp_asset_map: Address::new_from_array([1; 32]),
            global_trader_index: Address::new_from_array([2; 32]),
            active_trader_buffer: Address::new_from_array([3; 32]),
        }
    }

    #[test]
    fn the_discriminants_are_the_idls() {
        // Phoenix Eternal's IDL, as published on 2026-12-03.
        assert_eq!(
            PhoenixInstruction::ConsumeWithdrawQueue.discriminant(),
            [228, 40, 211, 139, 39, 212, 116, 113]
        );
        assert_eq!(
            PhoenixInstruction::LiquidateViaMarketOrder.discriminant(),
            [251, 241, 184, 108, 70, 70, 127, 198]
        );
        assert_eq!(
            PhoenixInstruction::LiquidationTransfer.discriminant(),
            [57, 218, 215, 68, 174, 23, 204, 127]
        );
    }

    #[test]
    fn the_log_authority_is_the_programs_pda() {
        assert_eq!(
            log_authority(&PROD_PHOENIX_PROGRAM_ID),
            PROD_PHOENIX_LOG_AUTHORITY
        );
        // The global configuration is one too, PDA(["global"]), as the IDL declares.
        assert_eq!(
            Address::find_program_address(&[b"global"], &PROD_PHOENIX_PROGRAM_ID).0,
            PROD_PHOENIX_GLOBAL_CONFIGURATION
        );
    }

    #[test]
    fn a_crank_names_the_request_it_pays() {
        let [
            global_vault,
            withdraw_queue,
            token_program,
            wallet,
            destination,
            trader,
        ] = [10, 11, 12, 13, 14, 15].map(|byte| Address::new_from_array([byte; 32]));
        let crank = consume_withdraw_queue(
            &exchange(),
            &Crank {
                global_vault,
                withdraw_queue,
                token_program,
                wallet,
                destination,
                trader,
            },
        );
        assert_eq!(crank.program_id, PROD_PHOENIX_PROGRAM_ID);
        assert_eq!(
            crank.data,
            PhoenixInstruction::ConsumeWithdrawQueue.discriminant()
        );
        let names: Vec<_> = crank.accounts.iter().map(|meta| meta.pubkey).collect();
        assert_eq!(names.len(), 12);
        assert_eq!(
            names[..3],
            [
                PROD_PHOENIX_PROGRAM_ID,
                PROD_PHOENIX_LOG_AUTHORITY,
                PROD_PHOENIX_GLOBAL_CONFIGURATION
            ]
        );
        assert_eq!(names[8..], [token_program, wallet, destination, trader]);
        // Nobody signs: anyone may crank.
        assert!(crank.accounts.iter().all(|meta| !meta.is_signer));
    }

    #[test]
    fn a_liquidation_by_market_order_encodes_its_parameters() {
        let liquidator = Address::new_from_array([7; 32]);
        let trader = Address::new_from_array([8; 32]);
        let book = Book {
            orderbook: Address::new_from_array([9; 32]),
            splines: Address::new_from_array([10; 32]),
        };
        let liquidation =
            liquidate_via_market_order(&exchange(), liquidator, trader, &book, 5_000, 20_000);
        let (discriminant, args) = liquidation.data.split_at(8);
        assert_eq!(
            discriminant,
            PhoenixInstruction::LiquidateViaMarketOrder.discriminant()
        );
        assert_eq!(args.len(), LIQUIDATION_PARAMS_LEN);
        assert_eq!(args[..32], [0; 32]);
        assert_eq!(args[32..40], 5_000_u64.to_le_bytes());
        assert_eq!(args[40..48], 20_000_u64.to_le_bytes());
        assert_eq!(args[48], 0);

        let signers: Vec<_> = liquidation
            .accounts
            .iter()
            .filter(|meta| meta.is_signer)
            .map(|meta| meta.pubkey)
            .collect();
        assert_eq!(signers, [liquidator]);
        assert_eq!(liquidation.accounts[4].pubkey, trader);
        assert_eq!(liquidation.accounts[5].pubkey, trader);
        assert_eq!(liquidation.accounts.len(), 11);
    }

    #[test]
    fn a_liquidation_transfer_encodes_one_request() {
        let liquidator = Address::new_from_array([7; 32]);
        let account = Address::new_from_array([8; 32]);
        let trader = Address::new_from_array([9; 32]);
        let transfer = liquidation_transfer(&exchange(), liquidator, account, trader, 2, 5_000);
        let (discriminant, args) = transfer.data.split_at(8);
        assert_eq!(
            discriminant,
            PhoenixInstruction::LiquidationTransfer.discriminant()
        );
        assert_eq!(args.len(), TRANSFER_PARAMS_LEN);
        assert_eq!(args[..4], 1_u32.to_le_bytes());
        assert_eq!(args[4..12], 2_u64.to_le_bytes());
        assert_eq!(args[12..20], 5_000_u64.to_le_bytes());
        assert_eq!(args[20], 0);

        let names: Vec<_> = transfer.accounts.iter().map(|meta| meta.pubkey).collect();
        assert_eq!(names[4..7], [liquidator, account, trader]);
        assert!(transfer.accounts[4].is_signer);
        assert_eq!(transfer.accounts.len(), 9);
    }
}
