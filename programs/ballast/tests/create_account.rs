//! `create_account` on the host: the owner's account is created at the program address of its
//! seeds with the canonical bump, holding exactly its first state, and its first event records
//! its settings; the owner pays the rent; an address someone funded first is still created;
//! anything else is refused unchanged, without an event.

mod common;

use ballast_math::{Bps, Settings};
use ballast_program::error::BallastError;
use ballast_program::events::{SettingsChange, SettingsChanged};
use ballast_program::state::{BallastAccount, SEED};
use common::fixtures::{
    OTHER_PROGRAM, OWNER, STRANGER, address, create_account, emitting, nothing_at, owner, read,
    settings, settings_changed, system_program, update_settings,
};
use common::{Account, Entry, NO_EVENTS, Outcome, TestEnv, run};
use pinocchio::program_error::ProgramError;
use pinocchio::pubkey::Pubkey;
use solana_address::Address;

const NOW: i64 = 1_765_000_000;
const RENT: u64 = TestEnv::rent(BallastAccount::LEN);
const WALLET: u64 = 1_000_000_000;

/// The owner paying, the account at `account`, the System program, the event's accounts.
fn accounts(account: Account) -> Vec<Entry> {
    emitting([
        owner().writable().into(),
        account.into(),
        system_program().into(),
    ])
}

fn create(index: u16, account: Account) -> Outcome {
    run(
        &accounts(account),
        &create_account(index, &settings()),
        &TestEnv::at(NOW),
    )
}

/// The state a new account of `OWNER` with number `index` holds: one event so far.
fn first_state(index: u16) -> BallastAccount {
    let mut state =
        BallastAccount::new(OWNER, index, address(&OWNER, index).1, (&settings()).into());
    state.event_count = 1.into();
    state
}

/// The event of a new account at `key`: its first, recording the settings it starts with.
fn first_event(key: &[u8; 32]) -> SettingsChanged {
    SettingsChanged::new(
        key,
        1,
        TestEnv::moment(NOW),
        SettingsChange::Created,
        NOW,
        (&settings()).into(),
    )
}

mod create {
    use super::*;

    #[test]
    fn the_owner_gets_an_account_at_its_program_address() {
        let (key, _) = address(&OWNER, 0);
        let outcome = create(0, nothing_at(key));
        assert_eq!(outcome.result, Ok(()));

        let account = &outcome.accounts[1];
        assert_eq!(account.key, key);
        assert_eq!(account.owner, ballast_program::ID);
        assert_eq!(account.lamports, RENT);
        assert_eq!(account.data.len(), BallastAccount::LEN);
        assert_eq!(read(account), first_state(0));
        assert_eq!(outcome.accounts[0].lamports, WALLET - RENT);

        assert_eq!(outcome.events.len(), 1);
        assert_eq!(settings_changed(&outcome.events[0]), first_event(&key));
    }

    /// Threat: T-10.
    #[test]
    fn each_number_is_an_account_of_its_own() {
        for index in [1, 7, u16::MAX] {
            let (key, _) = address(&OWNER, index);
            assert_ne!(key, address(&OWNER, 0).0);
            let outcome = create(index, nothing_at(key));
            assert_eq!(outcome.result, Ok(()), "{index}");
            assert_eq!(read(&outcome.accounts[1]), first_state(index), "{index}");
            assert_eq!(settings_changed(&outcome.events[0]), first_event(&key));
        }
    }

    #[test]
    fn the_new_account_takes_owner_instructions() {
        let (key, _) = address(&OWNER, 0);
        let created = create(0, nothing_at(key));
        let mut safer = settings();
        safer.trading.min = Bps::new(70_000);
        let updated = run(
            &emitting([owner().into(), created.accounts[1].clone().into()]),
            &update_settings(&safer),
            &TestEnv::at(NOW),
        );
        assert_eq!(updated.result, Ok(()));
        assert_eq!(read(&updated.accounts[1]).settings.settings(), Ok(safer));
        assert_eq!(settings_changed(&updated.events[0]).header.seq.get(), 2);
    }

    /// Threat: T-13.
    #[test]
    fn an_address_funded_first_is_still_created() {
        // Anyone can send lamports to the address first; that must not block the owner.
        let (key, _) = address(&OWNER, 0);
        for funded in [1, RENT - 1, RENT, RENT + 5] {
            let outcome = create(
                0,
                Account {
                    lamports: funded,
                    ..nothing_at(key)
                },
            );
            assert_eq!(outcome.result, Ok(()), "{funded}");
            let account = &outcome.accounts[1];
            assert_eq!(account.owner, ballast_program::ID, "{funded}");
            assert_eq!(account.lamports, funded.max(RENT), "{funded}");
            assert_eq!(read(account), first_state(0), "{funded}");
            let paid = RENT.saturating_sub(funded);
            assert_eq!(outcome.accounts[0].lamports, WALLET - paid, "{funded}");
            assert_eq!(settings_changed(&outcome.events[0]), first_event(&key));
        }
    }
}

mod create_attacks {
    use super::*;

    /// Asserts that `entries` with `data` fail with `error`, change no account and emit
    /// nothing.
    fn refused(entries: &[Entry], data: &[u8], error: impl Into<ProgramError>) {
        let outcome = run(entries, data, &TestEnv::at(NOW));
        assert_eq!(outcome.result, Err(error.into()));
        for (after, entry) in outcome.accounts.iter().zip(entries) {
            if let Entry::Account(before) = entry {
                assert_eq!(after, before, "an account changed although the call failed");
            }
        }
        assert_eq!(outcome.events, NO_EVENTS, "a refused call emitted an event");
    }

    fn here() -> Account {
        nothing_at(address(&OWNER, 0).0)
    }

    fn data() -> Vec<u8> {
        create_account(0, &settings())
    }

    #[test]
    fn the_owner_must_be_able_to_pay() {
        let mut entries = accounts(here());
        entries[0] = owner().into();
        refused(&entries, &data(), BallastError::NotWritable);
    }

    #[test]
    fn the_owner_must_afford_the_rent() {
        let mut entries = accounts(here());
        entries[0] = Account {
            lamports: RENT - 1,
            ..owner().writable()
        }
        .into();
        refused(&entries, &data(), ProgramError::Custom(1));
    }

    #[test]
    fn another_owners_address_is_refused() {
        refused(
            &accounts(nothing_at(address(&STRANGER, 0).0)),
            &data(),
            BallastError::WrongAddress,
        );
    }

    /// Threat: T-10.
    #[test]
    fn another_numbers_address_is_refused() {
        refused(
            &accounts(nothing_at(address(&OWNER, 1).0)),
            &data(),
            BallastError::WrongAddress,
        );
    }

    #[test]
    fn an_address_with_another_bump_is_refused() {
        // A program address too, but not the canonical one: an owner has one account per number.
        let (_, canonical) = address(&OWNER, 0);
        let other = (0..canonical)
            .rev()
            .find_map(|bump| {
                Address::create_program_address(
                    &[SEED, &OWNER, &0u16.to_le_bytes(), &[bump]],
                    &Address::new_from_array(ballast_program::ID),
                )
                .ok()
            })
            .unwrap();
        refused(
            &accounts(nothing_at(other.to_bytes())),
            &data(),
            BallastError::WrongAddress,
        );
    }

    #[test]
    fn the_owners_wallet_is_not_the_account() {
        let mut entries = accounts(here());
        entries[1] = Entry::Duplicate(0);
        refused(&entries, &data(), BallastError::WrongAddress);
    }

    /// Threat: T-12.
    #[test]
    fn an_existing_account_is_not_created_again() {
        let created = create(0, here());
        assert_eq!(created.result, Ok(()));
        refused(
            &accounts(created.accounts[1].clone()),
            &data(),
            BallastError::AccountAlreadyExists,
        );
    }

    /// Threat: T-12.
    #[test]
    fn an_address_with_data_or_another_owner_is_refused() {
        let with_data = Account {
            data: vec![0; 8],
            ..here()
        };
        refused(
            &accounts(with_data),
            &data(),
            BallastError::AccountAlreadyExists,
        );
        let owned = Account {
            owner: OTHER_PROGRAM,
            ..here()
        };
        refused(
            &accounts(owned),
            &data(),
            BallastError::AccountAlreadyExists,
        );
    }

    /// Threat: T-54.
    #[test]
    fn invalid_settings_are_refused() {
        let mut invalid = settings();
        invalid.trading.min = invalid.trading.max;
        refused(
            &accounts(here()),
            &create_account(0, &invalid),
            BallastError::InvalidTradingBand,
        );
    }

    #[test]
    fn malformed_arguments_are_refused() {
        let data = data();
        refused(
            &accounts(here()),
            &data[..data.len() - 1],
            BallastError::InvalidInstructionData,
        );
        refused(
            &accounts(here()),
            &[data.as_slice(), &[0]].concat(),
            BallastError::InvalidInstructionData,
        );
    }
}

/// For any owner and number, the account lands at the address the Solana SDK derives, with its
/// canonical bump, and holds exactly its first state.
mod properties {
    use proptest::prelude::*;

    use super::*;

    proptest! {
        #[test]
        fn any_owner_gets_its_account_at_the_sdks_address(
            owner_key in any::<[u8; 32]>(),
            index in any::<u16>(),
        ) {
            let (key, bump) = address(&owner_key, index);
            let payer: Pubkey = owner_key;
            let outcome = run(
                &emitting([
                    Account::wallet(payer).signer().writable().into(),
                    nothing_at(key).into(),
                    system_program().into(),
                ]),
                &create_account(index, &settings()),
                &TestEnv::at(NOW),
            );
            prop_assert_eq!(outcome.result, Ok(()));
            let expected: Settings = settings();
            let mut state = BallastAccount::new(owner_key, index, bump, (&expected).into());
            state.event_count = 1.into();
            prop_assert_eq!(read(&outcome.accounts[1]), state);
            prop_assert_eq!(settings_changed(&outcome.events[0]), first_event(&key));
        }
    }
}
