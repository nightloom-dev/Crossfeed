//! Phoenix's exchange as a whole: whether it trades, and the settings its authority holds
//! over every trader, which the fork moves as the authority would.
//!
//! Phoenix keeps them in its `GlobalConfig`. Its status flags say whether the exchange is
//! initialized and active, or in maintenance; and it records the cluster restart its
//! authority last acknowledged. Phoenix refuses deposits, withdrawals and orders unless the
//! exchange is active, not in maintenance, and the cluster has not restarted since that
//! acknowledgement (`phoenix-rise-accounts`' `is_exchange_active`). Offsets come from the
//! crate's layout of 0.15; each write is read back through its view before it is stored.

use phoenix_rise_accounts::global_config::{GlobalConfig, LastRestartSlot};

use super::{GLOBAL_CONFIG, Phoenix, layout, write_u64};
use crate::{Account, Address, ForkError};

/// Where the exchange's status flags sit: after the discriminant, the config's own key, its
/// eight authorities, five more keys, two fee counters and the withdraw queue's key.
const STATUS_AT: usize = 504;
/// The status flag of maintenance: while it is set, Phoenix refuses all but cancellations.
const MAINTENANCE: u8 = 1 << 2;
/// Where `deposit_cooldown_period_in_slots` sits.
const COOLDOWN_AT: usize = 512;
/// Where the cluster restart the authority last acknowledged sits (`phoenix-rise-accounts`
/// asserts this offset itself).
const ACKNOWLEDGED_AT: usize = 1096;

impl Phoenix<'_> {
    /// Whether Phoenix's exchange is active, as Phoenix decides it: initialized and active,
    /// not in maintenance, and the cluster's last restart acknowledged by its authority.
    ///
    /// # Errors
    ///
    /// [`ForkError::Layout`] if the `GlobalConfig` is not what `phoenix-rise-accounts` reads,
    /// or the `LastRestartSlot` sysvar not what the runtime keeps.
    pub fn exchange_active(&self) -> Result<bool, ForkError> {
        let (_, account) = self.global_config()?;
        let restart = LastRestartSlot::Known(self.fork.last_restart_slot()?);
        Ok(config(&account)?.is_exchange_active(restart))
    }

    /// Puts Phoenix's exchange into maintenance, or takes it out, as its authority may.
    /// In maintenance Phoenix refuses deposits, withdrawals and orders with
    /// `ExchangeStateDisallowsAction`. It still cancels orders and answers Hawkeye's views;
    /// its withdraw queue's crank runs, but drops each request (`ExchangeInactive`) instead of
    /// paying it.
    ///
    /// # Errors
    ///
    /// [`ForkError::Layout`] if the `GlobalConfig` is not what `phoenix-rise-accounts` reads;
    /// then nothing changes.
    pub fn set_maintenance(&mut self, on: bool) -> Result<(), ForkError> {
        let (address, mut account) = self.global_config()?;
        let before = config(&account)?.exchange_status();
        let after = if on {
            before | MAINTENANCE
        } else {
            before & !MAINTENANCE
        };
        let status = account
            .data
            .get_mut(STATUS_AT)
            .ok_or_else(|| layout(GLOBAL_CONFIG, "no status flags"))?;
        *status = after;
        if config(&account)?.exchange_status() != after {
            return Err(layout(
                GLOBAL_CONFIG,
                "the status flags are not where expected",
            ));
        }
        self.fork.set_account(address, account)
    }

    /// Acknowledges the cluster's last restart, as Phoenix's authority does to resume the
    /// exchange after one ([`Fork::restart_cluster`](crate::Fork::restart_cluster)).
    ///
    /// # Errors
    ///
    /// [`ForkError::Layout`] if the `GlobalConfig` is not what `phoenix-rise-accounts` reads,
    /// or the `LastRestartSlot` sysvar not what the runtime keeps; then nothing changes.
    pub fn acknowledge_restart(&mut self) -> Result<(), ForkError> {
        let slot = self.fork.last_restart_slot()?;
        self.write_setting(ACKNOWLEDGED_AT, slot, |config| {
            config.acknowledged_restart_slot()
        })
    }

    /// How many slots after a deposit Phoenix refuses a withdrawal from the trader.
    ///
    /// # Errors
    ///
    /// [`ForkError::Layout`] if the `GlobalConfig` is not what `phoenix-rise-accounts` reads.
    pub fn deposit_cooldown(&self) -> Result<u64, ForkError> {
        let (_, account) = self.global_config()?;
        Ok(config(&account)?.deposit_cooldown_period_in_slots())
    }

    /// Sets how many slots after a deposit Phoenix refuses a withdrawal, as its authority
    /// may.
    ///
    /// # Errors
    ///
    /// [`ForkError::Layout`] if the `GlobalConfig` is not what `phoenix-rise-accounts` reads;
    /// then nothing changes.
    pub fn set_deposit_cooldown(&mut self, slots: u64) -> Result<(), ForkError> {
        self.write_setting(COOLDOWN_AT, slots, |config| {
            config.deposit_cooldown_period_in_slots()
        })
    }

    /// Writes one `u64` setting of the `GlobalConfig` at `at`, and checks that `read` finds it.
    fn write_setting(
        &mut self,
        at: usize,
        value: u64,
        read: impl Fn(&GlobalConfig) -> u64,
    ) -> Result<(), ForkError> {
        let (address, mut account) = self.global_config()?;
        write_u64(&mut account.data, at, value, GLOBAL_CONFIG)?;
        if read(&config(&account)?) != value {
            return Err(layout(
                GLOBAL_CONFIG,
                format!("byte {at} is not the setting expected"),
            ));
        }
        self.fork.set_account(address, account)
    }

    /// The `GlobalConfig`'s address and account.
    fn global_config(&self) -> Result<(Address, Account), ForkError> {
        let address = self.fork.address(GLOBAL_CONFIG)?;
        let account = self
            .fork
            .account(&address)
            .ok_or_else(|| layout(GLOBAL_CONFIG, "the account does not exist"))?;
        Ok((address, account))
    }
}

fn config(account: &Account) -> Result<GlobalConfig, ForkError> {
    GlobalConfig::try_from_account_bytes(&account.data)
        .map_err(|error| layout(GLOBAL_CONFIG, error))
}
