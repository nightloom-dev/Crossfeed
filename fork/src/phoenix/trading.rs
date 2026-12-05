//! Trader accounts on Phoenix, as Ballast's will be: registered, activated, funded with
//! USDC through Ember, trading, withdrawing, and liquidated.
//!
//! Phoenix's SDK (`phoenix-rise-ix`) builds most of the instructions, and
//! [`instructions`](super::instructions) the rest. The SDK takes Phoenix's addresses from
//! the `PHOENIX_ENV` variable (mainnet or beta), so each of its instructions is checked to
//! call the fork's programs with the fork's accounts before it is sent.
//!
//! Two steps of a trader's life need keys of Phoenix's that the fork does not have:
//! activation, which Phoenix's onboarder signs, and changes to what a trader may do, which
//! its risk authority signs. The fork writes their outcome instead
//! ([`Phoenix::activate`], [`Phoenix::set_capabilities`]).

use phoenix_rise_accounts::{
    trader::{Trader, TraderCapabilityFlags, TraderHeader, TraderPosition},
    withdraw_queue::{WithdrawQueue, WithdrawQueueHeader},
};
use phoenix_rise_ix::{
    deposit_funds::{DepositFundsParams, create_deposit_funds_ix},
    ember_deposit::{EmberDepositParams, create_ember_deposit_ix},
    ember_withdraw::{EmberWithdrawParams, create_ember_withdraw_ix},
    market_order::{MarketOrderParams, create_place_market_order_ix},
    register_trader::{RegisterTraderParams, create_register_trader_ix},
    types::Side,
    uncross_crank::{UncrossCrankParams, create_uncross_crank_ix},
    withdraw_funds::{WithdrawFundsParams, create_withdraw_funds_ix},
};
use solana_compute_budget_interface::ComputeBudgetInstruction;

use super::{
    ETERNAL, GLOBAL_CONFIG, Phoenix,
    instructions::{self, Book, Crank, liquidate_via_market_order, liquidation_transfer},
    layout, write_u64,
};
use crate::{Account, Address, ForkError, Instruction, Keypair, Receipt, Signer as _};

const EMBER: &str = "phoenix_ember";
/// Phoenix's collateral token, which Ember mints one for one for USDC.
const COLLATERAL_MINT: &str = "phoenix.collateral_mint";
const USDC_MINT: &str = "tokens.usdc_mint";
/// Phoenix's withdraw queue, in `fork/accounts.toml`.
pub(super) const WITHDRAW_QUEUE: &str = "phoenix.withdraw_queue";

/// A trader account's seeds: "trader", its authority, its PDA index and its subaccount.
const TRADER_SEED: &[u8] = b"trader";
/// Phoenix activates a wallet's first cross-margin account only: PDA index 0, subaccount 0.
const PDA_INDEX: u8 = 0;
const SUBACCOUNT: u8 = 0;
/// The most positions an account holds: Phoenix's API registers accounts with 128.
const MAX_POSITIONS: u64 = 128;
/// Orders and liquidations match against the book, whose depth sets what they cost: a
/// transaction's maximum leaves room for any.
const MATCH_COMPUTE_UNITS: u32 = 1_400_000;
/// The crossed orders each uncross crank matches. One costs about 12,000 compute units on the
/// snapshot's SOL market, over about 100,000 for the crank itself, so a crank of this many
/// leaves room in a transaction. The keeper and the close-all CLI send the same, the SDK's
/// (`uncrossCrankInstruction` in `packages/sdk/src/venues/phoenix.ts`).
const UNCROSS_MATCHES: u64 = 32;
/// The most uncross cranks [`Phoenix::uncross`] sends before it gives up on a book that keeps
/// changing.
const MAX_UNCROSS_CRANKS: usize = 64;

/// Where a trader account's header ends: its positions follow.
const TRADER_HEADER_LEN: usize = size_of::<TraderHeader>();
/// The withdraw queue's budget (`WithdrawThrottle`) follows its discriminant and sequence
/// number: the most it holds, what remains, what each slot adds, and the slot it was last
/// brought up to date at.
const BUDGET_REMAINING_AT: usize = 32;
const BUDGET_UPDATED_AT: usize = 48;

/// A trader account on Phoenix: see [`Phoenix::register`].
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub struct PhoenixTrader {
    /// The trader account.
    pub address: Address,
    /// Its authority, which signs its deposits, withdrawals and orders.
    pub authority: Address,
}

/// What a withdrawal did.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Withdrawal {
    /// Phoenix paid it in the transaction, to the authority's token account.
    Paid(Receipt),
    /// Phoenix queued it, in place of any request the trader had queued, and paid nothing:
    /// its withdrawal budget did not cover it. [`Phoenix::consume_withdraw_queue`] pays it
    /// once the budget does.
    Queued(Receipt),
}

impl Withdrawal {
    /// The transaction.
    #[must_use]
    pub const fn receipt(&self) -> &Receipt {
        match self {
            Self::Paid(receipt) | Self::Queued(receipt) => receipt,
        }
    }
}

/// Phoenix's withdrawal budget and fees, all in quote lots (millionths of a dollar).
///
/// A withdrawal within the budget is paid at once, for no fee, and spends it; the budget
/// refills by a fixed amount each slot, up to its maximum. One beyond it waits in
/// Phoenix's withdraw queue, and pays the enqueueing fee when the queue pays it.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct WithdrawalLimits {
    /// The most the budget holds.
    pub max_budget: u64,
    /// What it holds now, as of `updated_slot`.
    pub remaining_budget: u64,
    /// What each slot adds.
    pub replenish_per_slot: u64,
    /// The slot it was last brought up to date at.
    pub updated_slot: u64,
    /// What the queue holds in all.
    pub queued: u64,
    /// A withdrawal fee the queue records, which neither path charged on the fork
    /// (2026-12-03).
    pub withdrawal_fee: u64,
    /// The fee of a queued withdrawal, taken from the trader's collateral when the queue
    /// pays it.
    pub enqueueing_fee: u64,
}

impl Phoenix<'_> {
    /// Registers a trader account for `authority`: its first cross-margin account, the
    /// only one Phoenix activates. The authority does not sign, so it can be a program's
    /// address; the fork's payer pays the rent.
    ///
    /// The account can do nothing that needs activation yet: see [`Phoenix::activate`].
    ///
    /// # Errors
    ///
    /// [`ForkError::Transaction`] if Phoenix refuses, as it does for an authority that has
    /// registered already.
    pub fn register(&mut self, authority: Address) -> Result<PhoenixTrader, ForkError> {
        let program = self.fork.address(ETERNAL)?;
        let (address, _) = Address::find_program_address(
            &[TRADER_SEED, authority.as_ref(), &[PDA_INDEX, SUBACCOUNT]],
            &program,
        );
        let params = RegisterTraderParams::builder()
            .payer(self.fork.payer())
            .trader(authority)
            .trader_account(address)
            .max_positions(MAX_POSITIONS)
            .trader_pda_index(PDA_INDEX)
            .subaccount_index(SUBACCOUNT)
            .build()?;
        let register = self.eternal(create_register_trader_ix(params)?)?;
        self.fork.send(&[register])?;

        let registered = self.trader(address)?;
        if registered.authority != authority {
            return Err(ForkError::Unexpected(format!(
                "Phoenix registered {address} for {}, not {authority}",
                registered.authority
            )));
        }
        Ok(registered)
    }

    /// The trader account at `address`: for accounts this harness did not register, such
    /// as Ballast's.
    ///
    /// # Errors
    ///
    /// [`ForkError::Layout`] if there is no Phoenix trader account at `address`.
    pub fn trader(&self, address: Address) -> Result<PhoenixTrader, ForkError> {
        let (_, header) = self.header(address)?;
        Ok(PhoenixTrader {
            address,
            authority: Address::new_from_array(*header.authority()),
        })
    }

    /// Activates a registered trader, as Phoenix's onboarder does: it may then deposit,
    /// withdraw and increase its risk, besides placing orders. On mainnet the onboarder
    /// signs this (Phoenix's API or a Flight builder's onboarding key); the fork writes the
    /// capabilities it grants instead.
    ///
    /// # Errors
    ///
    /// [`ForkError::Layout`] if there is no Phoenix trader account at the trader's address.
    pub fn activate(&mut self, trader: &PhoenixTrader) -> Result<(), ForkError> {
        let flags = self.capabilities(trader)?;
        let granted = flags.as_u32() | TraderCapabilityFlags::cold().as_u32();
        self.set_capabilities(trader, TraderCapabilityFlags::new(granted))
    }

    /// What a trader may do: Phoenix's capability flags.
    ///
    /// # Errors
    ///
    /// [`ForkError::Layout`] if there is no Phoenix trader account at the trader's address.
    pub fn capabilities(&self, trader: &PhoenixTrader) -> Result<TraderCapabilityFlags, ForkError> {
        Ok(self.header(trader.address)?.1.capability_flags())
    }

    /// Sets what a trader may do, as Phoenix's risk authority does when it freezes an
    /// account or makes it reduce-only ([`TraderCapabilityFlags::frozen`],
    /// [`TraderCapabilityFlags::reduce_only`]).
    ///
    /// # Errors
    ///
    /// [`ForkError::Layout`] if there is no Phoenix trader account at the trader's address,
    /// and [`ForkError::OutOfRange`] if `flags` sets bits Phoenix does not define.
    pub fn set_capabilities(
        &mut self,
        trader: &PhoenixTrader,
        flags: TraderCapabilityFlags,
    ) -> Result<(), ForkError> {
        if flags.has_reserved_bits() {
            return Err(ForkError::OutOfRange(format!(
                "capability flags {:#b}: bits {:#b} are not Phoenix's",
                flags.as_u32(),
                flags.reserved_bits()
            )));
        }
        let (mut account, mut header) = self.header(trader.address)?;
        header.trader_state.flags = flags.as_u32();
        account
            .data
            .get_mut(..TRADER_HEADER_LEN)
            .ok_or_else(|| layout(&trader.address.to_string(), "shorter than its header"))?
            .copy_from_slice(bytemuck::bytes_of(&header));
        self.fork.set_account(trader.address, account)
    }

    /// A trader's collateral, in quote lots (millionths of a dollar): what it deposited,
    /// less what it withdrew, plus its realized profits, less its losses, fees and funding.
    ///
    /// # Errors
    ///
    /// [`ForkError::Layout`] if there is no Phoenix trader account at the trader's address.
    pub fn collateral(&self, trader: &PhoenixTrader) -> Result<i64, ForkError> {
        Ok(self
            .header(trader.address)?
            .1
            .trader_state
            .quote_lot_collateral
            .as_inner())
    }

    /// A trader's position in the market `symbol`, in base lots: positive long, negative
    /// short, zero if it has none.
    ///
    /// # Errors
    ///
    /// As [`Phoenix::market`], and [`ForkError::Layout`] if there is no Phoenix trader
    /// account at the trader's address.
    pub fn position(&self, trader: &PhoenixTrader, symbol: &str) -> Result<i64, ForkError> {
        Ok(self
            .position_entry(trader, symbol)?
            .map_or(0, |position| position.base_lot_position.as_inner()))
    }

    /// The quote lots a trader's position in the market `symbol` carries: what its sells
    /// brought in less what its buys paid, at the prices they filled at
    /// (`virtual_quote_lot_position`); zero if it has none. A fill of `b` base lots at `p`
    /// quote lots each moves it by `p · b`, down for a buy, up for a sell; Phoenix takes its
    /// fees from the collateral.
    ///
    /// # Errors
    ///
    /// As [`Phoenix::position`].
    pub fn position_quote(&self, trader: &PhoenixTrader, symbol: &str) -> Result<i64, ForkError> {
        Ok(self
            .position_entry(trader, symbol)?
            .map_or(0, |position| position.virtual_quote_lot_position.as_inner()))
    }

    /// A trader's position in the market `symbol`, if it has one.
    fn position_entry(
        &self,
        trader: &PhoenixTrader,
        symbol: &str,
    ) -> Result<Option<TraderPosition>, ForkError> {
        let asset = u64::from(self.market(symbol)?.asset_id);
        let (account, _) = self.header(trader.address)?;
        let name = trader.address.to_string();
        let view =
            Trader::try_from_account_bytes(&account.data).map_err(|error| layout(&name, error))?;
        let mut positions = view
            .positions()
            .filter(|(asset_id, _)| *asset_id == asset)
            .map(|(_, position)| position.to_position());
        let position = positions.next();
        if positions.next().is_some() {
            return Err(layout(&name, format!("two positions in {symbol}")));
        }
        Ok(position)
    }

    /// Wraps `amount` of USDC, in its smallest unit, from `owner`'s associated token
    /// account into Phoenix's collateral token, through Ember. The account for the
    /// collateral token is created if missing.
    ///
    /// # Errors
    ///
    /// [`ForkError::Sdk`] for an amount of zero, and [`ForkError::Transaction`] if Ember
    /// refuses.
    pub fn wrap_usdc(&mut self, owner: &Keypair, amount: u64) -> Result<Receipt, ForkError> {
        let wrap = self.wrap(owner.pubkey(), amount)?;
        self.fork.send_signed(&[wrap], &[owner])
    }

    /// Unwraps `amount` of Phoenix's collateral token, in its smallest unit, from `owner`'s
    /// associated token account into USDC, through Ember. The USDC account is created if
    /// missing.
    ///
    /// # Errors
    ///
    /// As [`Phoenix::wrap_usdc`].
    pub fn unwrap_usdc(&mut self, owner: &Keypair, amount: u64) -> Result<Receipt, ForkError> {
        let (usdc, collateral) = self.ember_accounts(owner.pubkey(), Wrapping::Out)?;
        let params = EmberWithdrawParams::builder()
            .trader(owner.pubkey())
            .usdc_mint(self.fork.address(USDC_MINT)?)
            .canonical_mint(self.fork.address(COLLATERAL_MINT)?)
            .trader_usdc_account(usdc)
            .trader_phoenix_account(collateral)
            .amount(Some(amount))
            .build()?;
        let unwrap = self.ember(create_ember_withdraw_ix(params)?)?;
        self.fork.send_signed(&[unwrap], &[owner])
    }

    /// Deposits `amount` of Phoenix's collateral token, in its smallest unit (a quote lot),
    /// from the authority's associated token account.
    ///
    /// # Errors
    ///
    /// [`ForkError::Sign`] if `authority` is not the trader's, [`ForkError::Sdk`] for an
    /// amount of zero, and [`ForkError::Transaction`] if Phoenix refuses, as it does for a
    /// trader not activated.
    pub fn deposit(
        &mut self,
        trader: &PhoenixTrader,
        authority: &Keypair,
        amount: u64,
    ) -> Result<Receipt, ForkError> {
        let deposit = self.deposit_instruction(trader, amount)?;
        self.fork.send_signed(&[deposit], &[authority])
    }

    /// Deposits `amount` of USDC, in its smallest unit, from the authority's associated
    /// token account, wrapping it through Ember in the same transaction: the way a trader
    /// funds its account.
    ///
    /// # Errors
    ///
    /// As [`Phoenix::deposit`].
    pub fn deposit_usdc(
        &mut self,
        trader: &PhoenixTrader,
        authority: &Keypair,
        amount: u64,
    ) -> Result<Receipt, ForkError> {
        let wrap = self.wrap(trader.authority, amount)?;
        let deposit = self.deposit_instruction(trader, amount)?;
        self.fork.send_signed(&[wrap, deposit], &[authority])
    }

    /// Withdraws `amount` of collateral, in quote lots, into the authority's associated
    /// token account for Phoenix's collateral token, which is created if missing. Phoenix
    /// pays it at once if its withdrawal budget allows, and queues it otherwise.
    ///
    /// # Errors
    ///
    /// As [`Phoenix::deposit`], and [`ForkError::Unexpected`] if Phoenix neither paid the
    /// amount nor queued it.
    pub fn withdraw(
        &mut self,
        trader: &PhoenixTrader,
        authority: &Keypair,
        amount: u64,
    ) -> Result<Withdrawal, ForkError> {
        let mint = self.fork.address(COLLATERAL_MINT)?;
        let destination = self.fork.ensure_token_account(&trader.authority, &mint)?;
        let exchange = self.exchange()?;
        let params = WithdrawFundsParams::builder()
            .trader(trader.authority)
            .trader_account(trader.address)
            .perp_asset_map(exchange.perp_asset_map)
            .global_vault(self.fork.address("phoenix.global_vault")?)
            .trader_token_account(destination)
            .global_trader_index(vec![exchange.global_trader_index])
            .active_trader_buffer(vec![exchange.active_trader_buffer])
            .withdraw_queue(self.fork.address(WITHDRAW_QUEUE)?)
            .amount(amount)
            .build()?;
        let withdraw = self.eternal(create_withdraw_funds_ix(params)?)?;

        let before = self.fork.token_balance(&trader.authority, &mint)?;
        let receipt = self.fork.send_signed(&[withdraw], &[authority])?;
        let after = self.fork.token_balance(&trader.authority, &mint)?;
        let paid = after.checked_sub(before).ok_or_else(|| {
            ForkError::Unexpected(format!(
                "a withdrawal took {before} - {after} from the wallet"
            ))
        })?;
        match (paid, self.queued_withdrawal(trader)?) {
            (paid, None) if paid == amount => Ok(Withdrawal::Paid(receipt)),
            (0, Some(queued)) if queued == amount => Ok(Withdrawal::Queued(receipt)),
            (paid, queued) => Err(ForkError::Unexpected(format!(
                "a withdrawal of {amount} paid {paid} and left {queued:?} queued"
            ))),
        }
    }

    /// The trader's queued withdrawal, in quote lots, if it has one.
    ///
    /// # Errors
    ///
    /// [`ForkError::Layout`] if the withdraw queue is not what Phoenix's views read, and
    /// [`ForkError::Unexpected`] if the trader has two requests queued.
    pub fn queued_withdrawal(&self, trader: &PhoenixTrader) -> Result<Option<u64>, ForkError> {
        let (_, account) = self.withdraw_queue()?;
        let queue = WithdrawQueue::try_from_account_bytes(&account.data)
            .map_err(|error| layout(WITHDRAW_QUEUE, error))?;
        let mut requests = Vec::new();
        for entry in queue.iter() {
            let request = entry
                .map_err(|error| layout(WITHDRAW_QUEUE, error))?
                .request;
            if request.is_active() && request.trader_key() == trader.address.to_bytes() {
                requests.push(request.amount().as_inner());
            }
        }
        match requests[..] {
            [] => Ok(None),
            [amount] => Ok(Some(amount)),
            _ => Err(ForkError::Unexpected(format!(
                "{} has {} withdrawals queued",
                trader.address,
                requests.len()
            ))),
        }
    }

    /// Runs Phoenix's withdraw queue crank for the trader's queued request, which anyone
    /// may do: if its withdrawal budget allows, Phoenix pays the request into the
    /// authority's token account and takes it and the enqueueing fee from the trader's
    /// collateral; otherwise the request stays queued.
    ///
    /// # Errors
    ///
    /// [`ForkError::Transaction`] if Phoenix refuses.
    pub fn consume_withdraw_queue(&mut self, trader: &PhoenixTrader) -> Result<Receipt, ForkError> {
        let mint = self.fork.address(COLLATERAL_MINT)?;
        let destination = self.fork.token_account(&trader.authority, &mint)?;
        self.consume_withdraw_queue_into(trader, destination)
    }

    /// Runs Phoenix's withdraw queue crank for the trader's queued request, naming
    /// `destination` as the token account to pay: what a cranker chooses.
    ///
    /// # Errors
    ///
    /// [`ForkError::Transaction`] if Phoenix refuses.
    pub fn consume_withdraw_queue_into(
        &mut self,
        trader: &PhoenixTrader,
        destination: Address,
    ) -> Result<Receipt, ForkError> {
        let crank = self.consume_withdraw_queue_instruction(trader, destination)?;
        self.fork.send(&[crank])
    }

    /// Phoenix's withdraw queue crank for the trader's queued request, naming `destination`
    /// as the token account to pay, for a transaction of the caller's: a keeper sends it
    /// beside the instruction that takes the payout.
    ///
    /// # Errors
    ///
    /// [`ForkError::UnknownName`] if the snapshot lacks one of Phoenix's accounts.
    pub fn consume_withdraw_queue_instruction(
        &self,
        trader: &PhoenixTrader,
        destination: Address,
    ) -> Result<Instruction, ForkError> {
        let crank = Crank {
            global_vault: self.fork.address("phoenix.global_vault")?,
            withdraw_queue: self.fork.address(WITHDRAW_QUEUE)?,
            token_program: self.fork.address("spl_token")?,
            wallet: trader.authority,
            destination,
            trader: trader.address,
        };
        Ok(instructions::consume_withdraw_queue(
            &self.exchange()?,
            &crank,
        ))
    }

    /// Phoenix's withdrawal budget and fees.
    ///
    /// # Errors
    ///
    /// [`ForkError::Layout`] if the withdraw queue is not what Phoenix's views read.
    pub fn withdrawal_limits(&self) -> Result<WithdrawalLimits, ForkError> {
        let (_, account) = self.withdraw_queue()?;
        Ok(limits(&queue_header(&account)?))
    }

    /// Sets what remains of Phoenix's withdrawal budget, as of now: it refills from there at
    /// Phoenix's pace. Zero sends every withdrawal of this slot to the queue.
    ///
    /// # Errors
    ///
    /// [`ForkError::Layout`] if the withdraw queue is not what Phoenix's views read, and
    /// [`ForkError::OutOfRange`] if `remaining` exceeds the budget's maximum. Either way,
    /// nothing changes.
    pub fn set_withdraw_budget(&mut self, remaining: u64) -> Result<(), ForkError> {
        let (address, mut account) = self.withdraw_queue()?;
        let before = limits(&queue_header(&account)?);
        if remaining > before.max_budget {
            return Err(ForkError::OutOfRange(format!(
                "a withdrawal budget of {remaining}, above its maximum of {}",
                before.max_budget
            )));
        }
        let slot = self.fork.clock().slot;
        write_u64(
            &mut account.data,
            BUDGET_REMAINING_AT,
            remaining,
            WITHDRAW_QUEUE,
        )?;
        write_u64(&mut account.data, BUDGET_UPDATED_AT, slot, WITHDRAW_QUEUE)?;
        let after = limits(&queue_header(&account)?);
        let expected = WithdrawalLimits {
            remaining_budget: remaining,
            updated_slot: slot,
            ..before
        };
        if after != expected {
            return Err(layout(
                WITHDRAW_QUEUE,
                "the budget is not at the expected offsets",
            ));
        }
        self.fork.set_account(address, account)
    }

    /// Places a market order of `base_lots` on `symbol`'s book for the trader: Phoenix fills
    /// what the book offers and cancels the rest.
    ///
    /// Phoenix refuses to trade on a mark price older than its threshold: after a warp,
    /// [`Phoenix::restamp`] first.
    ///
    /// # Errors
    ///
    /// As [`Phoenix::market`] and [`Phoenix::deposit`].
    pub fn market_order(
        &mut self,
        trader: &PhoenixTrader,
        authority: &Keypair,
        symbol: &str,
        side: Side,
        base_lots: u64,
    ) -> Result<Receipt, ForkError> {
        let market = self.market(symbol)?;
        let exchange = self.exchange()?;
        let params = MarketOrderParams::builder()
            .trader(trader.authority)
            .trader_account(trader.address)
            .perp_asset_map(exchange.perp_asset_map)
            .orderbook(market.orderbook)
            .spline_collection(market.splines)
            .global_trader_index(vec![exchange.global_trader_index])
            .active_trader_buffer(vec![exchange.active_trader_buffer])
            .side(side)
            .num_base_lots(base_lots)
            .symbol(symbol)
            .build()?;
        let order = self.eternal(create_place_market_order_ix(params)?)?;
        self.fork
            .send_signed(&[match_budget(), order], &[authority])
    }

    /// Liquidates part of the trader's position in `symbol` by a market order, which any
    /// wallet may sign once the trader is below its maintenance margin: Phoenix closes up
    /// to `base_lots` at prices no worse than `limit_ticks` and cancels the rest.
    ///
    /// # Errors
    ///
    /// As [`Phoenix::market`], and [`ForkError::Transaction`] if Phoenix refuses, as it
    /// does for a healthy trader.
    pub fn liquidate_via_market_order(
        &mut self,
        liquidator: &Keypair,
        trader: &PhoenixTrader,
        symbol: &str,
        base_lots: u64,
        limit_ticks: u64,
    ) -> Result<Receipt, ForkError> {
        let market = self.market(symbol)?;
        let book = Book {
            orderbook: market.orderbook,
            splines: market.splines,
        };
        let liquidation = liquidate_via_market_order(
            &self.exchange()?,
            liquidator.pubkey(),
            trader.address,
            &book,
            base_lots,
            limit_ticks,
        );
        self.fork
            .send_signed(&[match_budget(), liquidation], &[liquidator])
    }

    /// Moves up to `base_lots` of the trader's position in `symbol` to `liquidator`'s
    /// account at the mark price, which any activated trader may do once the trader is
    /// below its backstop margin.
    ///
    /// # Errors
    ///
    /// As [`Phoenix::market`], [`ForkError::Sign`] if `liquidator` is not the authority of
    /// `liquidator_account`, and [`ForkError::Transaction`] if Phoenix refuses, as it does
    /// for a trader above its backstop margin.
    pub fn liquidation_transfer(
        &mut self,
        liquidator: &Keypair,
        liquidator_account: &PhoenixTrader,
        trader: &PhoenixTrader,
        symbol: &str,
        base_lots: u64,
    ) -> Result<Receipt, ForkError> {
        let asset = self.market(symbol)?.asset_id;
        let transfer = liquidation_transfer(
            &self.exchange()?,
            liquidator_account.authority,
            liquidator_account.address,
            trader.address,
            u64::from(asset),
            base_lots,
        );
        self.fork
            .send_signed(&[match_budget(), transfer], &[liquidator])
    }

    /// Uncrosses `symbol`'s book: matches each order resting on it that crosses its market
    /// makers' quotes against them, by Phoenix's uncross crank, which any wallet may send.
    /// Each crank matches at most 32 orders; cranks follow until one leaves
    /// the book's resting orders as they were. Returns each crank's receipt.
    ///
    /// A move of the price ([`Phoenix::scale_mark_prices`]) moves the market makers' quotes
    /// past orders resting at the old prices, as a fast market does on mainnet. Phoenix
    /// uncrosses such a book at the start of a taker's order, all of it whatever the order's
    /// own match limit, and the order pays for it: on the snapshot, a buy on SOL after a 15%
    /// rise paid about 350,000 compute units for 29 crossed asks. The crank does that work in
    /// transactions of its own.
    ///
    /// # Errors
    ///
    /// As [`Phoenix::market`] and [`Phoenix::resting_orders`], [`ForkError::Transaction`] if
    /// Phoenix refuses a crank, and [`ForkError::Unexpected`] if the book still changes after
    /// 64 cranks.
    pub fn uncross(&mut self, symbol: &str) -> Result<Vec<Receipt>, ForkError> {
        let mut resting = self.resting_orders(symbol)?;
        let mut receipts = Vec::new();
        while receipts.len() < MAX_UNCROSS_CRANKS {
            receipts.push(self.crank_uncross(symbol)?);
            let now = self.resting_orders(symbol)?;
            if now == resting {
                return Ok(receipts);
            }
            resting = now;
        }
        Err(ForkError::Unexpected(format!(
            "the {symbol} book still changed after {MAX_UNCROSS_CRANKS} uncross cranks"
        )))
    }

    /// Sends Phoenix's uncross crank for `symbol`'s book once, in a transaction of its own,
    /// as a keeper does (ADR 0012, "a crossed book"): it matches at most 32 of the orders
    /// resting across the market makers' quotes, and nothing on a book that is not crossed.
    ///
    /// # Errors
    ///
    /// As [`Phoenix::market`], and [`ForkError::Transaction`] if Phoenix refuses the crank.
    pub fn crank_uncross(&mut self, symbol: &str) -> Result<Receipt, ForkError> {
        let crank = self.uncross_crank(symbol)?;
        self.fork.send(&[match_budget(), crank])
    }

    /// Phoenix's uncross crank for `symbol`'s book, matching at most [`UNCROSS_MATCHES`]
    /// orders, checked to call the fork's Eternal.
    fn uncross_crank(&self, symbol: &str) -> Result<Instruction, ForkError> {
        let market = self.market(symbol)?;
        let exchange = self.exchange()?;
        let params = UncrossCrankParams::builder()
            .perp_asset_map(exchange.perp_asset_map)
            .orderbook(market.orderbook)
            .spline_collection(market.splines)
            .global_trader_index(vec![exchange.global_trader_index])
            .active_trader_buffer(vec![exchange.active_trader_buffer])
            .match_limit(UNCROSS_MATCHES)
            .build()?;
        self.eternal(create_uncross_crank_ix(params)?)
    }

    /// The trader account at `address` and its header, checked to be Phoenix's.
    fn header(&self, address: Address) -> Result<(Account, TraderHeader), ForkError> {
        let name = address.to_string();
        let account = self
            .fork
            .account(&address)
            .ok_or_else(|| layout(&name, "the trader account does not exist"))?;
        if account.owner != self.fork.address(ETERNAL)? {
            return Err(layout(&name, "not owned by Phoenix"));
        }
        let header = TraderHeader::try_read_from_account_bytes(&account.data)
            .map_err(|error| layout(&name, error))?;
        if *header.key() != address.to_bytes() {
            return Err(layout(&name, "a trader account of another address"));
        }
        Ok((account, header))
    }

    fn deposit_instruction(
        &self,
        trader: &PhoenixTrader,
        amount: u64,
    ) -> Result<Instruction, ForkError> {
        let mint = self.fork.address(COLLATERAL_MINT)?;
        let exchange = self.exchange()?;
        let params = DepositFundsParams::builder()
            .trader(trader.authority)
            .trader_account(trader.address)
            .canonical_mint(mint)
            .global_vault(self.fork.address("phoenix.global_vault")?)
            .trader_token_account(self.fork.token_account(&trader.authority, &mint)?)
            .global_trader_index(vec![exchange.global_trader_index])
            .active_trader_buffer(vec![exchange.active_trader_buffer])
            .amount(amount)
            .build()?;
        self.eternal(create_deposit_funds_ix(params)?)
    }

    /// Ember's instruction that wraps `amount` of `owner`'s USDC.
    fn wrap(&mut self, owner: Address, amount: u64) -> Result<Instruction, ForkError> {
        let (usdc, collateral) = self.ember_accounts(owner, Wrapping::In)?;
        let params = EmberDepositParams::builder()
            .trader(owner)
            .usdc_mint(self.fork.address(USDC_MINT)?)
            .canonical_mint(self.fork.address(COLLATERAL_MINT)?)
            .trader_usdc_account(usdc)
            .trader_phoenix_account(collateral)
            .amount(amount)
            .build()?;
        self.ember(create_ember_deposit_ix(params)?)
    }

    /// `owner`'s token accounts for USDC and for Phoenix's collateral token, creating the
    /// one Ember pays into if missing: Ember creates none.
    fn ember_accounts(
        &mut self,
        owner: Address,
        wrapping: Wrapping,
    ) -> Result<(Address, Address), ForkError> {
        let usdc = self.fork.address(USDC_MINT)?;
        let collateral = self.fork.address(COLLATERAL_MINT)?;
        Ok(match wrapping {
            Wrapping::In => (
                self.fork.token_account(&owner, &usdc)?,
                self.fork.ensure_token_account(&owner, &collateral)?,
            ),
            Wrapping::Out => (
                self.fork.ensure_token_account(&owner, &usdc)?,
                self.fork.token_account(&owner, &collateral)?,
            ),
        })
    }

    /// An SDK instruction for Phoenix Eternal, checked to call the fork's Phoenix and to
    /// name its global configuration.
    fn eternal(
        &self,
        instruction: phoenix_rise_ix::types::Instruction,
    ) -> Result<Instruction, ForkError> {
        self.checked(instruction.into(), ETERNAL, &[GLOBAL_CONFIG])
    }

    /// An SDK instruction for Ember, checked to call the fork's Ember with the fork's
    /// state and vault, which the SDK derives from Phoenix's program id.
    fn ember(
        &self,
        instruction: phoenix_rise_ix::types::Instruction,
    ) -> Result<Instruction, ForkError> {
        self.checked(
            instruction.into(),
            EMBER,
            &["phoenix.ember_state", "phoenix.ember_vault"],
        )
    }

    fn checked(
        &self,
        instruction: Instruction,
        program: &str,
        accounts: &[&str],
    ) -> Result<Instruction, ForkError> {
        let hint = "Phoenix's SDK picks addresses by PHOENIX_ENV: is it set to beta?";
        if instruction.program_id != self.fork.address(program)? {
            return Err(layout(
                program,
                format!("the SDK calls another program. {hint}"),
            ));
        }
        for name in accounts {
            let address = self.fork.address(name)?;
            if !instruction
                .accounts
                .iter()
                .any(|meta| meta.pubkey == address)
            {
                return Err(layout(
                    name,
                    format!("the SDK names another account. {hint}"),
                ));
            }
        }
        Ok(instruction)
    }

    pub(super) fn withdraw_queue(&self) -> Result<(Address, Account), ForkError> {
        let address = self.fork.address(WITHDRAW_QUEUE)?;
        let account = self
            .fork
            .account(&address)
            .ok_or_else(|| layout(WITHDRAW_QUEUE, "the account does not exist"))?;
        if account.owner != self.fork.address(ETERNAL)? {
            return Err(layout(WITHDRAW_QUEUE, "not owned by Phoenix"));
        }
        Ok((address, account))
    }
}

/// Which way Ember converts.
#[derive(Clone, Copy)]
enum Wrapping {
    /// USDC into Phoenix's collateral token.
    In,
    /// Phoenix's collateral token into USDC.
    Out,
}

fn queue_header(account: &Account) -> Result<WithdrawQueueHeader, ForkError> {
    WithdrawQueueHeader::try_from_account_bytes(&account.data)
        .map_err(|error| layout(WITHDRAW_QUEUE, error))
}

fn limits(header: &WithdrawQueueHeader) -> WithdrawalLimits {
    let budget = header.withdraw_throttle();
    WithdrawalLimits {
        max_budget: budget.max_budget().as_inner(),
        remaining_budget: budget.remaining_budget().as_inner(),
        replenish_per_slot: budget.replenish_amount_per_slot().as_inner(),
        updated_slot: budget.last_update_slot(),
        queued: header.total_queued_amount().as_inner(),
        withdrawal_fee: header.withdrawal_fee().as_inner(),
        enqueueing_fee: header.enqueueing_fee().as_inner(),
    }
}

fn match_budget() -> Instruction {
    ComputeBudgetInstruction::set_compute_unit_limit(MATCH_COMPUTE_UNITS)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_budget_sits_where_the_queue_header_says() {
        // The header is 120 bytes: an 8-byte discriminant, a 16-byte sequence number,
        // then the budget's four u64s.
        assert_eq!(size_of::<WithdrawQueueHeader>(), 120);
        assert_eq!(BUDGET_REMAINING_AT, 8 + 16 + 8);
        assert_eq!(BUDGET_UPDATED_AT, 8 + 16 + 24);
        assert_eq!(TRADER_HEADER_LEN, 224);
    }

    /// The uncross crank's bytes as the keeper and the close-all CLI send them, the SDK's from
    /// these literals (`uncrossCrankInstruction` in `packages/sdk/src/venues/phoenix.ts`):
    /// Phoenix's discriminant, the match limit, and the accounts in this order and these roles.
    #[test]
    fn the_uncross_crank_is_what_the_keeper_and_the_cli_send() {
        let [
            perp_asset_map,
            orderbook,
            splines,
            trader_index,
            trader_buffer,
        ] = [1, 2, 3, 4, 5].map(|byte| Address::new_from_array([byte; 32]));
        let params = UncrossCrankParams::builder()
            .perp_asset_map(perp_asset_map)
            .orderbook(orderbook)
            .spline_collection(splines)
            .global_trader_index(vec![trader_index])
            .active_trader_buffer(vec![trader_buffer])
            .match_limit(UNCROSS_MATCHES)
            .build()
            .unwrap();
        let crank = create_uncross_crank_ix(params).unwrap();
        let mut data = vec![196, 121, 94, 253, 139, 42, 252, 147];
        data.extend_from_slice(&32_u64.to_le_bytes());
        assert_eq!(crank.data, data);
        let accounts: Vec<_> = crank
            .accounts
            .iter()
            .map(|meta| (meta.pubkey, meta.is_writable, meta.is_signer))
            .collect();
        assert_eq!(
            accounts,
            [
                (*phoenix_rise_ix::PHOENIX_PROGRAM_ID, false, false),
                (
                    *phoenix_rise_ix::constants::PHOENIX_LOG_AUTHORITY,
                    false,
                    false
                ),
                (
                    *phoenix_rise_ix::constants::PHOENIX_GLOBAL_CONFIGURATION,
                    true,
                    false
                ),
                (perp_asset_map, true, false),
                (trader_index, true, false),
                (trader_buffer, true, false),
                (orderbook, true, false),
                (splines, true, false),
            ]
        );
    }

    #[test]
    fn activation_grants_what_a_live_trader_has() {
        // A mainnet trader with open positions had exactly these flags on 2026-12-03:
        // everything but the HOT bit, which Phoenix sets itself.
        let granted = TraderCapabilityFlags::cold();
        assert_eq!(granted.as_u32(), 0b11_1110);
        assert!(granted.is_ready());
        assert!(!granted.is_hot());
    }
}
