//! The program's Kamino adapter against mainnet's klend.
//!
//! A keypair stands in for the Ballast account's PDA: it signs, at the top level, the
//! instructions the adapter's encoders build, which the program sends by CPI with the PDA's
//! signature. The adapter's readers then read what klend wrote, and are compared with
//! `klend-interface`'s reading of the same bytes. This checks what the host tests cannot: that
//! the deployed klend accepts the encoders' bytes and accounts, that the reserve reader finds
//! the vaults and farms the JLP market really uses, and that the obligation reader agrees with
//! klend after each operation.
//!
//! Like the other fork tests, these need the mainnet snapshot (`make fork-test`) and assert
//! relations that hold for any recent mainnet state. With `--nocapture` they print the compute
//! units of each instruction.
#![allow(
    clippy::unwrap_used,
    clippy::expect_used,
    clippy::panic,
    clippy::arithmetic_side_effects,
    missing_docs
)]

use std::time::Duration;

use ballast_fork::{
    AccountMeta, Address, Fork, ForkError, Instruction, KaminoReserve, Keypair, Receipt, Scale,
    Signer as _, keypair,
};
use ballast_program::venues::kamino::accounts::LENDING_MARKET_DISCRIMINATOR;
use ballast_program::venues::kamino::encode::{
    self, BorrowKeys, DepositKeys, FarmKeys, InitObligationFarmKeys, InitObligationKeys,
    InitUserMetadataKeys, KlendInstruction, OBLIGATION_ID, OBLIGATION_TAG, RefreshReserveKeys,
    RepayKeys, WithdrawKeys,
};
use ballast_program::venues::kamino::obligation::{OBLIGATION_LEN, Obligation, Positions};
use ballast_program::venues::kamino::reserve::{RESERVE_LEN, Reserve};
use ballast_program::venues::kamino::{
    FARMS_PROGRAM_ID, FarmKind, JLP_MARKET, JLP_RESERVE, KLEND_PROGRAM_ID, KaminoError,
    PriceChecks, TOKEN_PROGRAM_ID, USDC_RESERVE,
};
use klend_interface::state::{Obligation as KlendObligation, Reserve as KlendReserve};
use klend_interface::{ReserveInfo, from_account_data, pda};

mod common;
use common::fork;

/// A key as the adapter takes it.
type Key = [u8; 32];

/// One token in its smallest unit: JLP and USDC both have 6 decimals.
const TOKEN: u64 = 1_000_000;
/// What the stand-in deposits.
const DEPOSIT: u64 = 10_000 * TOKEN;
/// klend's `_sf` values are dollars times 2^60.
const SF_BITS: u32 = 60;

/// `key` as the fork's address.
fn address(key: Key) -> Address {
    Address::new_from_array(key)
}

/// `key` as `klend-interface`'s key type.
fn interface_key(key: Key) -> solana_pubkey_v2::Pubkey {
    solana_pubkey_v2::Pubkey::new_from_array(key)
}

/// One of the adapter's instructions, as the fork sends it.
fn sent<const ACCOUNTS: usize, const DATA: usize>(
    instruction: &KlendInstruction<'_, ACCOUNTS, DATA>,
) -> Instruction {
    let instruction = instruction.instruction();
    Instruction {
        program_id: address(*instruction.program_id),
        accounts: instruction
            .accounts
            .iter()
            .map(|meta| AccountMeta {
                pubkey: address(*meta.pubkey),
                is_signer: meta.is_signer,
                is_writable: meta.is_writable,
            })
            .collect(),
        data: instruction.data.to_vec(),
    }
}

/// A reserve as the adapter's reader reads it from the fork, with the stand-in's accounts in it.
#[derive(Clone, Copy, Debug)]
struct Side {
    reserve: Key,
    /// Pyth, Switchboard price, Switchboard TWAP and Scope prices, as the reserve's
    /// configuration names them. The adapter does not read them: a caller passes them, and
    /// klend checks them against the reserve. Here they come from `klend-interface`.
    oracles: [Option<Key>; 4],
    liquidity_mint: Key,
    supply_vault: Key,
    fee_vault: Key,
    collateral_mint: Key,
    collateral_vault: Key,
    /// The reserve's farm of its side, and the obligation's account in it.
    farm: Option<(Key, Key)>,
    /// The stand-in's token account of the liquidity mint.
    token_account: Key,
}

impl Side {
    /// The reserve at `reserve`, with `owner`'s token account of its liquidity and
    /// `obligation`'s account in its farm of the `kind` side.
    fn read(fork: &Fork, reserve: Key, kind: FarmKind, owner: &Address, obligation: Key) -> Self {
        let account = fork.account(&address(reserve)).unwrap();
        let read = Reserve::new(&account.data).unwrap();
        let info = ReserveInfo::from_account_data(interface_key(reserve), &account.data).unwrap();
        let oracle =
            |key: Option<solana_pubkey_v2::Pubkey>| key.map(solana_pubkey_v2::Pubkey::to_bytes);
        let farm = read.farm(kind).map(|farm| {
            let user_state =
                pda::farms_user_state(&interface_key(*farm), &interface_key(obligation));
            (*farm, user_state.0.to_bytes())
        });
        Self {
            reserve,
            oracles: [
                oracle(info.pyth_oracle),
                oracle(info.switchboard_price_oracle),
                oracle(info.switchboard_twap_oracle),
                oracle(info.scope_prices),
            ],
            liquidity_mint: *read.liquidity_mint(),
            supply_vault: *read.liquidity_supply_vault(),
            fee_vault: *read.liquidity_fee_vault(),
            collateral_mint: *read.collateral_mint(),
            collateral_vault: *read.collateral_supply_vault(),
            farm,
            token_account: fork
                .token_account(owner, &address(*read.liquidity_mint()))
                .unwrap()
                .to_bytes(),
        }
    }

    fn farm_keys(&self) -> Option<FarmKeys<'_>> {
        self.farm.as_ref().map(|(farm, user_state)| FarmKeys {
            obligation_farm_user_state: user_state,
            reserve_farm_state: farm,
        })
    }
}

/// A Kamino venue of a keypair standing in for the PDA, and the instructions the adapter
/// builds for it.
struct Venue {
    owner: Keypair,
    owner_key: Key,
    payer: Key,
    authority: Key,
    obligation: Key,
    user_metadata: Key,
    collateral: Side,
    debt: Side,
}

impl Venue {
    /// The venue of `owner` in the JLP market, not opened yet.
    fn of(fork: &Fork, owner: Keypair) -> Self {
        let owner_key = owner.pubkey().to_bytes();
        let klend = klend_interface::KLEND_PROGRAM_ID;
        let no_seed = interface_key([0; 32]);
        let obligation = pda::obligation(
            &klend,
            OBLIGATION_TAG,
            OBLIGATION_ID,
            &interface_key(owner_key),
            &interface_key(JLP_MARKET),
            &no_seed,
            &no_seed,
        )
        .0
        .to_bytes();
        let owner_address = owner.pubkey();
        Self {
            owner_key,
            payer: fork.payer().to_bytes(),
            authority: pda::lending_market_authority(&klend, &interface_key(JLP_MARKET))
                .0
                .to_bytes(),
            obligation,
            user_metadata: pda::user_metadata(&klend, &interface_key(owner_key))
                .0
                .to_bytes(),
            collateral: Side::read(
                fork,
                JLP_RESERVE,
                FarmKind::Collateral,
                &owner_address,
                obligation,
            ),
            debt: Side::read(
                fork,
                USDC_RESERVE,
                FarmKind::Debt,
                &owner_address,
                obligation,
            ),
            owner,
        }
    }

    fn init_user_metadata(&self) -> Instruction {
        sent(&encode::init_user_metadata(&InitUserMetadataKeys {
            owner: &self.owner_key,
            fee_payer: &self.payer,
            user_metadata: &self.user_metadata,
        }))
    }

    fn init_obligation(&self) -> Instruction {
        sent(&encode::init_obligation(&InitObligationKeys {
            owner: &self.owner_key,
            fee_payer: &self.payer,
            obligation: &self.obligation,
            lending_market: &JLP_MARKET,
            owner_user_metadata: &self.user_metadata,
        }))
    }

    /// The farm accounts klend creates for each side whose reserve has a farm.
    fn init_obligation_farms(&self) -> Vec<Instruction> {
        [
            (&self.collateral, FarmKind::Collateral),
            (&self.debt, FarmKind::Debt),
        ]
        .into_iter()
        .filter_map(|(side, kind)| {
            let (farm, user_state) = side.farm?;
            Some(sent(&encode::init_obligation_farms_for_reserve(
                &InitObligationFarmKeys {
                    payer: &self.payer,
                    owner: &self.owner_key,
                    obligation: &self.obligation,
                    lending_market_authority: &self.authority,
                    reserve: &side.reserve,
                    reserve_farm_state: &farm,
                    obligation_farm: &user_state,
                    lending_market: &JLP_MARKET,
                },
                kind,
            )))
        })
        .collect()
    }

    fn refresh_reserve(side: &Side) -> Instruction {
        let [pyth, switchboard_price, switchboard_twap, scope] = &side.oracles;
        sent(&encode::refresh_reserve(&RefreshReserveKeys {
            reserve: &side.reserve,
            lending_market: &JLP_MARKET,
            pyth_oracle: pyth.as_ref(),
            switchboard_price_oracle: switchboard_price.as_ref(),
            switchboard_twap_oracle: switchboard_twap.as_ref(),
            scope_prices: scope.as_ref(),
        }))
    }

    /// Both refreshes of reserves, then the refresh of the obligation with the reserves of its
    /// positions as the adapter reads them: what klend requires in the slot of an operation.
    fn refreshes(&self, fork: &Fork) -> Vec<Instruction> {
        let data = obligation_data(fork, self).expect("an open obligation");
        let positions = Obligation::new(&data).unwrap().positions().unwrap();
        let deposit = positions.deposit.map(|deposit| deposit.reserve);
        let borrow = positions.borrow.map(|borrow| borrow.reserve);
        vec![
            Self::refresh_reserve(&self.collateral),
            Self::refresh_reserve(&self.debt),
            sent(&encode::refresh_obligation(
                &JLP_MARKET,
                &self.obligation,
                deposit.as_ref(),
                borrow.as_ref(),
            )),
        ]
    }

    fn deposit(&self, amount: u64) -> Instruction {
        let side = &self.collateral;
        sent(
            &encode::deposit_reserve_liquidity_and_obligation_collateral_v2(
                &DepositKeys {
                    owner: &self.owner_key,
                    obligation: &self.obligation,
                    lending_market: &JLP_MARKET,
                    lending_market_authority: &self.authority,
                    reserve: &side.reserve,
                    reserve_liquidity_mint: &side.liquidity_mint,
                    reserve_liquidity_supply: &side.supply_vault,
                    reserve_collateral_mint: &side.collateral_mint,
                    reserve_destination_deposit_collateral: &side.collateral_vault,
                    user_source_liquidity: &side.token_account,
                    liquidity_token_program: &TOKEN_PROGRAM_ID,
                    farms: side.farm_keys(),
                },
                amount,
            ),
        )
    }

    fn withdraw(&self, amount: u64) -> Instruction {
        let side = &self.collateral;
        sent(
            &encode::withdraw_obligation_collateral_and_redeem_reserve_collateral_v2(
                &WithdrawKeys {
                    owner: &self.owner_key,
                    obligation: &self.obligation,
                    lending_market: &JLP_MARKET,
                    lending_market_authority: &self.authority,
                    withdraw_reserve: &side.reserve,
                    reserve_liquidity_mint: &side.liquidity_mint,
                    reserve_source_collateral: &side.collateral_vault,
                    reserve_collateral_mint: &side.collateral_mint,
                    reserve_liquidity_supply: &side.supply_vault,
                    user_destination_liquidity: &side.token_account,
                    liquidity_token_program: &TOKEN_PROGRAM_ID,
                    farms: side.farm_keys(),
                },
                amount,
            ),
        )
    }

    fn borrow(&self, amount: u64) -> Instruction {
        let side = &self.debt;
        sent(&encode::borrow_obligation_liquidity_v2(
            &BorrowKeys {
                owner: &self.owner_key,
                obligation: &self.obligation,
                lending_market: &JLP_MARKET,
                lending_market_authority: &self.authority,
                borrow_reserve: &side.reserve,
                borrow_reserve_liquidity_mint: &side.liquidity_mint,
                reserve_source_liquidity: &side.supply_vault,
                borrow_reserve_liquidity_fee_receiver: &side.fee_vault,
                user_destination_liquidity: &side.token_account,
                token_program: &TOKEN_PROGRAM_ID,
                farms: side.farm_keys(),
            },
            amount,
            Some(&JLP_RESERVE),
        ))
    }

    fn repay(&self, amount: u64) -> Instruction {
        let side = &self.debt;
        sent(&encode::repay_obligation_liquidity_v2(
            &RepayKeys {
                owner: &self.owner_key,
                obligation: &self.obligation,
                lending_market: &JLP_MARKET,
                repay_reserve: &side.reserve,
                reserve_liquidity_mint: &side.liquidity_mint,
                reserve_destination_liquidity: &side.supply_vault,
                user_source_liquidity: &side.token_account,
                token_program: &TOKEN_PROGRAM_ID,
                farms: side.farm_keys(),
                lending_market_authority: &self.authority,
            },
            amount,
            Some(&JLP_RESERVE),
        ))
    }
}

/// The obligation's data, unless klend closed it.
fn obligation_data(fork: &Fork, venue: &Venue) -> Option<Vec<u8>> {
    fork.account(&address(venue.obligation))
        .filter(|account| account.lamports > 0)
        .map(|account| account.data)
}

/// Opens the venue with the adapter's instructions, in one transaction.
fn open(fork: &mut Fork, name: &str) -> (Venue, Receipt) {
    let venue = Venue::of(fork, keypair(name));
    let mut instructions = vec![venue.init_user_metadata(), venue.init_obligation()];
    instructions.extend(venue.init_obligation_farms());
    let receipt = fork.send_signed(&instructions, &[&venue.owner]).unwrap();
    (venue, receipt)
}

/// Sends `operation` after the refreshes klend requires, the stand-in signing.
fn operate(fork: &mut Fork, venue: &Venue, operation: Instruction) -> Result<Receipt, ForkError> {
    let mut instructions = venue.refreshes(fork);
    instructions.push(operation);
    fork.send_signed(&instructions, &[&venue.owner])
}

/// Refreshes the reserves and the obligation, and returns the obligation's data as the
/// refresh left it, with the slot.
fn settle(fork: &mut Fork, venue: &Venue) -> (Vec<u8>, u64) {
    let refreshes = venue.refreshes(fork);
    fork.send(&refreshes).unwrap();
    (obligation_data(fork, venue).unwrap(), fork.clock().slot)
}

/// The logs of a transaction klend refused.
fn refused(result: Result<Receipt, ForkError>) -> Vec<String> {
    match result {
        Err(ForkError::Transaction { logs, .. }) => logs,
        other => panic!("expected klend to refuse, got {other:?}"),
    }
}

/// Whether a line of `logs` contains `text`.
fn logged(logs: &[String], text: &str) -> bool {
    logs.iter().any(|line| line.contains(text))
}

/// The compute units of each top-level instruction of a transaction, from its logs.
fn units_per_instruction(receipt: &Receipt) -> Vec<u64> {
    let mut depth = 0_usize;
    let mut units = Vec::new();
    for line in &receipt.logs {
        let words: Vec<&str> = line.split_whitespace().collect();
        match words.as_slice() {
            ["Program", _, "invoke", _] => depth += 1,
            ["Program", _, "consumed", consumed, "of", ..] if depth == 1 => {
                units.push(consumed.parse().unwrap());
            }
            ["Program", _, "success"] | ["Program", _, "failed:", ..] => depth -= 1,
            _ => {}
        }
    }
    units
}

/// Prints what a transaction cost, with `--nocapture`.
fn report(what: &str, receipt: &Receipt) {
    eprintln!(
        "{what}: {} compute units; per instruction {:?}",
        receipt.compute_units,
        units_per_instruction(receipt)
    );
}

/// `sf` in micro-dollars, rounded down or up.
fn micros(sf: u128, up: bool) -> i64 {
    let scaled = sf * 1_000_000;
    let fraction = scaled & ((1 << SF_BITS) - 1);
    i64::try_from((scaled >> SF_BITS) + u128::from(up && fraction != 0)).unwrap()
}

/// Checks that the adapter reads `data` as `klend-interface` does, and that the health it
/// takes from it, fresh in `slot` with the `required` price checks, is klend's values
/// rounded against the account.
fn assert_read_as_klend_does(data: &[u8], slot: u64, required: PriceChecks) {
    let ours = Obligation::new(data).unwrap();
    let theirs = from_account_data::<KlendObligation>(data).unwrap();
    assert_eq!(*ours.owner(), theirs.owner.to_bytes());
    assert_eq!(*ours.lending_market(), theirs.lending_market.to_bytes());
    let last_update = ours.last_update();
    assert_eq!(last_update.slot(), theirs.last_update.slot);
    assert_eq!(last_update.is_marked_stale(), theirs.last_update.stale != 0);
    assert_eq!(
        last_update.price_checks().bits(),
        theirs.last_update.price_status
    );

    let values = ours.values();
    let deposited = u128::from(theirs.deposited_value_sf);
    let debt = u128::from(theirs.borrow_factor_adjusted_debt_value_sf);
    let allowed = u128::from(theirs.allowed_borrow_value_sf);
    let unhealthy = u128::from(theirs.unhealthy_borrow_value_sf);
    assert_eq!(values.deposited_value_sf, deposited);
    assert_eq!(values.borrow_factor_adjusted_debt_value_sf, debt);
    assert_eq!(values.allowed_borrow_value_sf, allowed);
    assert_eq!(values.unhealthy_borrow_value_sf, unhealthy);

    let positions = ours.positions().unwrap();
    let no_key = solana_pubkey_v2::Pubkey::default();
    let deposits: Vec<_> = theirs
        .deposits
        .iter()
        .filter(|deposit| deposit.deposit_reserve != no_key)
        .collect();
    let borrows: Vec<_> = theirs
        .borrows
        .iter()
        .filter(|borrow| borrow.borrow_reserve != no_key)
        .collect();
    assert_eq!(usize::from(positions.deposit.is_some()), deposits.len());
    assert_eq!(usize::from(positions.borrow.is_some()), borrows.len());
    if let (Some(ours), [theirs]) = (positions.deposit, deposits.as_slice()) {
        assert_eq!(ours.reserve, theirs.deposit_reserve.to_bytes());
        assert_eq!(ours.collateral_amount, theirs.deposited_amount);
        assert_eq!(ours.market_value_sf, u128::from(theirs.market_value_sf));
    }
    if let (Some(ours), [theirs]) = (positions.borrow, borrows.as_slice()) {
        assert_eq!(ours.reserve, theirs.borrow_reserve.to_bytes());
        assert_eq!(
            ours.borrowed_amount_sf,
            u128::from(theirs.borrowed_amount_sf)
        );
        assert_eq!(ours.market_value_sf, u128::from(theirs.market_value_sf));
    }

    let health = ours.health(slot, required).unwrap();
    assert_eq!(health.collateral().micros(), micros(deposited, false));
    assert_eq!(health.debt().micros(), micros(debt, true));
    assert_eq!(health.allowed_debt().micros(), micros(allowed, false));
    assert_eq!(health.liquidation_debt().micros(), micros(unhealthy, false));
}

/// The USDC that `share_percent` of the obligation's borrow limit buys at klend's USDC price.
fn usdc_for(fork: &mut Fork, data: &[u8], share_percent: u128) -> u64 {
    let allowed_sf = Obligation::new(data)
        .unwrap()
        .values()
        .allowed_borrow_value_sf;
    let usdc_price_sf = fork
        .kamino()
        .price(KaminoReserve::Usdc)
        .unwrap()
        .market_price_sf;
    u64::try_from(allowed_sf * share_percent / 100 * u128::from(TOKEN) / usdc_price_sf).unwrap()
}

// Reading the market.

#[test]
#[ignore = "needs the mainnet snapshot: make fork-test"]
fn the_reserve_reader_reads_the_jlp_markets_reserves() {
    let fork = fork();
    let named = |name: &str| fork.address(name).unwrap().to_bytes();
    assert_eq!(named("kamino.jlp_market"), JLP_MARKET);
    assert_eq!(named("klend"), KLEND_PROGRAM_ID);
    let market = fork.account(&address(JLP_MARKET)).unwrap();
    assert_eq!(market.owner.to_bytes(), KLEND_PROGRAM_ID);
    assert_eq!(market.data[..8], LENDING_MARKET_DISCRIMINATOR);

    for (name, reserve, own_farm) in [
        ("jlp", JLP_RESERVE, FarmKind::Collateral),
        ("usdc", USDC_RESERVE, FarmKind::Debt),
    ] {
        assert_eq!(named(&format!("kamino.{name}_reserve")), reserve, "{name}");
        let account = fork.account(&address(reserve)).unwrap();
        assert_eq!(account.owner.to_bytes(), KLEND_PROGRAM_ID, "{name}");
        assert_eq!(account.data.len(), RESERVE_LEN, "{name}");
        let ours = Reserve::new(&account.data).unwrap();
        let theirs = from_account_data::<KlendReserve>(&account.data).unwrap();
        let field = |field: &str| named(&format!("kamino.{name}_reserve_{field}"));
        assert_eq!(*ours.lending_market(), JLP_MARKET, "{name}");
        assert_eq!(
            *ours.liquidity_mint(),
            named(&format!("tokens.{name}_mint")),
            "{name}"
        );
        assert_eq!(*ours.liquidity_supply_vault(), field("supply"), "{name}");
        assert_eq!(*ours.liquidity_fee_vault(), field("fee_vault"), "{name}");
        assert_eq!(*ours.collateral_mint(), field("collateral_mint"), "{name}");
        assert_eq!(
            *ours.collateral_supply_vault(),
            field("collateral_supply"),
            "{name}"
        );
        assert_eq!(*ours.liquidity_token_program(), TOKEN_PROGRAM_ID, "{name}");
        assert_eq!(
            ours.collateral_mint_total_supply(),
            theirs.collateral.mint_total_supply,
            "{name}"
        );
        assert_eq!(ours.last_update().slot(), theirs.last_update.slot, "{name}");
        assert_eq!(
            ours.last_update().price_checks().bits(),
            theirs.last_update.price_status,
            "{name}"
        );
        // The farm of the reserve's side in the venue: the one the fork snapshots.
        let farm_name = match own_farm {
            FarmKind::Collateral => format!("kamino.{name}_collateral_farm"),
            FarmKind::Debt => format!("kamino.{name}_debt_farm"),
        };
        assert_eq!(ours.farm(own_farm), Some(&named(&farm_name)), "{name}");
        assert_eq!(
            fork.account(&address(named(&farm_name)))
                .unwrap()
                .owner
                .to_bytes(),
            FARMS_PROGRAM_ID,
            "{name}"
        );
    }
}

// Opening.

#[test]
#[ignore = "needs the mainnet snapshot: make fork-test"]
fn the_adapters_instructions_open_the_venue() {
    let mut fork = fork();
    let (venue, receipt) = open(&mut fork, "ballast pda stand-in: open");
    report(
        "open: user metadata, obligation, collateral farm, debt farm",
        &receipt,
    );

    // klend created the obligation the adapter derives, owned by the stand-in, empty.
    let obligation = fork.account(&address(venue.obligation)).unwrap();
    assert_eq!(obligation.owner.to_bytes(), KLEND_PROGRAM_ID);
    assert_eq!(obligation.data.len(), OBLIGATION_LEN);
    let read = Obligation::new(&obligation.data).unwrap();
    assert_eq!(*read.owner(), venue.owner_key);
    assert_eq!(*read.lending_market(), JLP_MARKET);
    assert_eq!(
        read.positions().unwrap(),
        Positions {
            deposit: None,
            borrow: None
        }
    );
    // klend creates it marked stale: its values count only after a refresh, which an empty
    // obligation takes with no reserves.
    assert_eq!(
        read.last_update()
            .check_fresh(fork.clock().slot, PriceChecks::NONE),
        Err(KaminoError::ObligationStale)
    );
    let (data, slot) = settle(&mut fork, &venue);
    assert_read_as_klend_does(&data, slot, PriceChecks::ALL);
    let health = Obligation::new(&data)
        .unwrap()
        .health(slot, PriceChecks::ALL)
        .unwrap();
    assert_eq!(health.collateral().micros(), 0);
    assert_eq!(health.debt().micros(), 0);

    // The user metadata, and the obligation's account in each reserve's farm of its side.
    let user_metadata = fork.account(&address(venue.user_metadata)).unwrap();
    assert_eq!(user_metadata.owner.to_bytes(), KLEND_PROGRAM_ID);
    for side in [&venue.collateral, &venue.debt] {
        let (_, user_state) = side.farm.expect("the JLP market's reserves have farms");
        let account = fork.account(&address(user_state)).unwrap();
        assert_eq!(account.owner.to_bytes(), FARMS_PROGRAM_ID);
    }

    // klend creates each account once.
    let logs = refused(fork.send_signed(&[venue.init_obligation()], &[&venue.owner]));
    assert!(logged(&logs, "already in use"), "{logs:#?}");
}

// Operating.

#[test]
#[ignore = "needs the mainnet snapshot: make fork-test"]
fn the_adapters_instructions_deposit_borrow_repay_and_withdraw() {
    let mut fork = fork();
    let (venue, _) = open(&mut fork, "ballast pda stand-in: operations");
    let owner = venue.owner.pubkey();
    let (jlp, usdc) = (
        address(venue.collateral.liquidity_mint),
        address(venue.debt.liquidity_mint),
    );
    fork.set_token_balance(&owner, &jlp, DEPOSIT).unwrap();
    fork.set_token_balance(&owner, &usdc, 0).unwrap();

    // Deposit.
    let receipt = operate(&mut fork, &venue, venue.deposit(DEPOSIT)).unwrap();
    report(
        "deposit: refresh JLP, refresh USDC, refresh obligation, deposit",
        &receipt,
    );
    assert_eq!(fork.token_balance(&owner, &jlp).unwrap(), 0);
    // The deposit marked the obligation stale: its values count only after a refresh.
    let slot = fork.clock().slot;
    let data = obligation_data(&fork, &venue).unwrap();
    assert_eq!(
        Obligation::new(&data)
            .unwrap()
            .last_update()
            .check_fresh(slot, PriceChecks::NONE),
        Err(KaminoError::ObligationStale)
    );
    let (data, slot) = settle(&mut fork, &venue);
    assert_read_as_klend_does(&data, slot, PriceChecks::ALL);
    let deposited = Obligation::new(&data).unwrap();
    let deposit = deposited.positions().unwrap().deposit.unwrap();
    assert_eq!(deposit.reserve, JLP_RESERVE);
    assert!(deposit.collateral_amount > 0);
    assert!(deposited.positions().unwrap().borrow.is_none());
    let health = deposited.health(slot, PriceChecks::ALL).unwrap();
    assert!(health.collateral().is_positive());
    assert_eq!(health.debt().micros(), 0);

    // Borrow half the borrow limit.
    let borrowed = usdc_for(&mut fork, &data, 50);
    let receipt = operate(&mut fork, &venue, venue.borrow(borrowed)).unwrap();
    report(
        "borrow: refresh JLP, refresh USDC, refresh obligation, borrow",
        &receipt,
    );
    assert_eq!(fork.token_balance(&owner, &usdc).unwrap(), borrowed);
    let (data, slot) = settle(&mut fork, &venue);
    assert_read_as_klend_does(&data, slot, PriceChecks::ALL);
    let in_debt = Obligation::new(&data).unwrap();
    let borrow = in_debt.positions().unwrap().borrow.unwrap();
    assert_eq!(borrow.reserve, USDC_RESERVE);
    // What is owed is at least what was borrowed: klend adds its borrow fee to the debt.
    assert!(borrow.borrowed_amount_sf >= u128::from(borrowed) << SF_BITS);
    let health = in_debt.health(slot, PriceChecks::ALL).unwrap();
    assert!(health.debt().is_positive());
    assert!(health.debt() <= health.allowed_debt());

    // Repay all of it: `u64::MAX` repays the whole debt, interest and fee included.
    let held = 2 * borrowed;
    fork.set_token_balance(&owner, &usdc, held).unwrap();
    let receipt = operate(&mut fork, &venue, venue.repay(u64::MAX)).unwrap();
    report(
        "repay: refresh JLP, refresh USDC, refresh obligation, repay",
        &receipt,
    );
    let repaid = held - fork.token_balance(&owner, &usdc).unwrap();
    assert!(repaid >= borrowed, "{repaid} < {borrowed}");
    let (data, slot) = settle(&mut fork, &venue);
    assert_read_as_klend_does(&data, slot, PriceChecks::ALL);
    let repaid_positions = Obligation::new(&data).unwrap().positions().unwrap();
    assert!(repaid_positions.borrow.is_none());
    assert_eq!(repaid_positions.deposit.unwrap().reserve, JLP_RESERVE);

    // Withdraw all of it: `u64::MAX`. klend then closes the obligation, its rent going to the
    // owner.
    let rent = fork.account(&address(venue.obligation)).unwrap().lamports;
    let owner_lamports = fork.account(&owner).map_or(0, |account| account.lamports);
    let receipt = operate(&mut fork, &venue, venue.withdraw(u64::MAX)).unwrap();
    report(
        "withdraw: refresh JLP, refresh USDC, refresh obligation, withdraw",
        &receipt,
    );
    assert!(obligation_data(&fork, &venue).is_none());
    assert_eq!(
        fork.account(&owner).unwrap().lamports,
        owner_lamports + rent
    );
    let back = fork.token_balance(&owner, &jlp).unwrap();
    assert!(
        back <= DEPOSIT && DEPOSIT - back <= 1,
        "{back} of {DEPOSIT}"
    );
}

#[test]
#[ignore = "needs the mainnet snapshot: make fork-test"]
fn klend_operates_only_on_refreshes_of_the_slot() {
    let mut fork = fork();
    let (venue, _) = open(&mut fork, "ballast pda stand-in: freshness");
    let owner = venue.owner.pubkey();
    let (jlp, usdc) = (
        address(venue.collateral.liquidity_mint),
        address(venue.debt.liquidity_mint),
    );
    fork.set_token_balance(&owner, &jlp, DEPOSIT).unwrap();
    fork.set_token_balance(&owner, &usdc, 0).unwrap();
    operate(&mut fork, &venue, venue.deposit(DEPOSIT / 2)).unwrap();
    let (data, slot) = settle(&mut fork, &venue);
    assert!(
        Obligation::new(&data)
            .unwrap()
            .health(slot, PriceChecks::ALL)
            .is_ok()
    );

    // A second later, the values are of a past slot: the reader refuses them.
    fork.warp(Duration::from_secs(1)).unwrap();
    fork.kamino().restamp().unwrap();
    let now = fork.clock().slot;
    assert!(now > slot);
    let data = obligation_data(&fork, &venue).unwrap();
    assert_eq!(
        Obligation::new(&data)
            .unwrap()
            .health(now, PriceChecks::LIQUIDATION),
        Err(KaminoError::ObligationStale.into())
    );

    // So does klend, without the refreshes. A borrow checks its reserve first.
    let logs = refused(fork.send_signed(&[venue.borrow(TOKEN)], &[&venue.owner]));
    assert!(logged(&logs, "Error Code: ReserveStale"), "{logs:#?}");
    // A deposit refreshes its own reserve, for interest and with no price, and checks the
    // obligation.
    let logs = refused(fork.send_signed(&[venue.deposit(TOKEN)], &[&venue.owner]));
    assert!(logged(&logs, "Error Code: ObligationStale"), "{logs:#?}");
    // The reserves refreshed, and not the obligation.
    let reserves_only = fork.send_signed(
        &[
            Venue::refresh_reserve(&venue.collateral),
            Venue::refresh_reserve(&venue.debt),
            venue.borrow(TOKEN),
        ],
        &[&venue.owner],
    );
    let logs = refused(reserves_only);
    assert!(logged(&logs, "Error Code: ObligationStale"), "{logs:#?}");
    // The obligation refreshed without the reserve of its deposit.
    let without_position = fork.send(&[
        Venue::refresh_reserve(&venue.collateral),
        Venue::refresh_reserve(&venue.debt),
        sent(&encode::refresh_obligation(
            &JLP_MARKET,
            &venue.obligation,
            None,
            None,
        )),
    ]);
    let logs = refused(without_position);
    assert!(
        logged(&logs, "Error Code: InvalidAccountInput"),
        "{logs:#?}"
    );

    // With every refresh in the slot, both go through.
    operate(&mut fork, &venue, venue.borrow(TOKEN)).unwrap();
    operate(&mut fork, &venue, venue.deposit(TOKEN)).unwrap();
}

#[test]
#[ignore = "needs the mainnet snapshot: make fork-test"]
fn a_borrow_needs_every_price_check_and_a_repayment_none() {
    let mut fork = fork();
    let (venue, _) = open(&mut fork, "ballast pda stand-in: price checks");
    let owner = venue.owner.pubkey();
    let (jlp, usdc) = (
        address(venue.collateral.liquidity_mint),
        address(venue.debt.liquidity_mint),
    );
    fork.set_token_balance(&owner, &jlp, DEPOSIT).unwrap();
    fork.set_token_balance(&owner, &usdc, 0).unwrap();
    operate(&mut fork, &venue, venue.deposit(DEPOSIT / 2)).unwrap();
    let (data, _) = settle(&mut fork, &venue);
    let borrowed = usdc_for(&mut fork, &data, 10);
    operate(&mut fork, &venue, venue.borrow(borrowed)).unwrap();

    // JLP falls by 30% at once: its TWAP has not followed, so that check fails at the
    // refresh, which klend still completes.
    fork.kamino()
        .scale_spot_price(KaminoReserve::Jlp, Scale::percent(70))
        .unwrap();
    let (data, slot) = settle(&mut fork, &venue);
    let jlp_checks = fork.kamino().price(KaminoReserve::Jlp).unwrap().checks;
    assert!(
        !jlp_checks.passed(ballast_fork::PriceChecks::TWAP),
        "{jlp_checks:?}"
    );
    // The obligation keeps the checks that all its reserves passed: the reader takes its
    // values where a liquidation's checks are enough, and not where every check is needed.
    assert_read_as_klend_does(&data, slot, PriceChecks::LIQUIDATION);
    let obligation = Obligation::new(&data).unwrap();
    let checks = obligation.last_update().price_checks();
    assert!(!checks.contains(PriceChecks::TWAP), "{checks:?}");
    assert_eq!(
        obligation.health(slot, PriceChecks::ALL),
        Err(KaminoError::PriceChecksMissing.into())
    );

    // klend refuses to borrow, and to withdraw while in debt: it calls a missing check stale.
    let logs = refused(operate(&mut fork, &venue, venue.borrow(TOKEN)));
    assert!(logged(&logs, "Error Code: ObligationStale"), "{logs:#?}");
    let status = format!("price status: {:08b}", checks.bits());
    assert!(logged(&logs, &status), "{logs:#?}");
    let logs = refused(operate(&mut fork, &venue, venue.withdraw(TOKEN)));
    assert!(logged(&logs, "Error Code: ReserveStale"), "{logs:#?}");
    let status = format!("price status: {:08b}", jlp_checks.bits());
    assert!(logged(&logs, &status), "{logs:#?}");
    // It takes a deposit and a repayment.
    operate(&mut fork, &venue, venue.deposit(TOKEN)).unwrap();
    fork.set_token_balance(&owner, &usdc, 2 * borrowed).unwrap();
    operate(&mut fork, &venue, venue.repay(u64::MAX)).unwrap();
    // Out of debt, a withdrawal needs no price check either.
    operate(&mut fork, &venue, venue.withdraw(TOKEN)).unwrap();
}

// Closing and opening again.

#[test]
#[ignore = "needs the mainnet snapshot: make fork-test"]
fn an_obligation_closed_by_its_last_withdrawal_opens_again() {
    let mut fork = fork();
    let (venue, _) = open(&mut fork, "ballast pda stand-in: reopen");
    let owner = venue.owner.pubkey();
    let jlp = address(venue.collateral.liquidity_mint);
    fork.set_token_balance(&owner, &jlp, DEPOSIT).unwrap();
    operate(&mut fork, &venue, venue.deposit(DEPOSIT)).unwrap();
    operate(&mut fork, &venue, venue.withdraw(u64::MAX)).unwrap();
    assert!(obligation_data(&fork, &venue).is_none());

    // The user metadata and the farm accounts outlive the obligation.
    assert!(fork.account(&address(venue.user_metadata)).is_some());
    for side in [&venue.collateral, &venue.debt] {
        let (_, user_state) = side.farm.unwrap();
        assert!(fork.account(&address(user_state)).is_some());
    }
    // So opening again is creating the obligation alone, at the same address.
    let receipt = fork
        .send_signed(&[venue.init_obligation()], &[&venue.owner])
        .unwrap();
    report("init_obligation again", &receipt);
    let receipt = operate(&mut fork, &venue, venue.deposit(DEPOSIT)).unwrap();
    report("deposit after reopening", &receipt);
    let (data, slot) = settle(&mut fork, &venue);
    assert_read_as_klend_does(&data, slot, PriceChecks::ALL);
    let deposit = Obligation::new(&data)
        .unwrap()
        .positions()
        .unwrap()
        .deposit
        .unwrap();
    assert_eq!(deposit.reserve, JLP_RESERVE);
}
