//! Dispatch: from instruction data to the instruction's handler.

use pinocchio::ProgramResult;
use pinocchio::account_info::AccountInfo;
use pinocchio::pubkey::Pubkey;

use crate::env::Env;
use crate::error::BallastError;
use crate::events;
use crate::instruction::Tag;
use crate::instructions;

/// Runs one instruction. The entrypoint calls this with the runtime's syscalls; host tests call
/// it with a fixed time and a model of the System program ([`crate::env`]).
///
/// # Errors
/// [`BallastError::WrongProgramId`] if the program runs under another address, so that every
/// account it owns is checked against [`crate::ID`]; otherwise the instruction's error.
/// Data that starts with [`events::TAG`] is an event this program emitted, and goes to the
/// event path before any instruction tag is read (ADR 0005).
pub fn process(
    program_id: &Pubkey,
    accounts: &[AccountInfo],
    data: &[u8],
    env: &impl Env,
) -> ProgramResult {
    if program_id != &crate::ID {
        return Err(BallastError::WrongProgramId.into());
    }
    if data.starts_with(&events::TAG) {
        return instructions::event::process(accounts);
    }
    let (tag, args) = Tag::parse(data)?;
    match tag {
        Tag::CreateAccount => instructions::create_account::process(accounts, args, env),
        Tag::OpenKamino => instructions::open_kamino::process(accounts, args, env),
        Tag::OpenPhoenix => instructions::open_phoenix::process(accounts, args, env),
        Tag::UpdateSettings => instructions::update_settings::process(accounts, args, env),
        Tag::DepositCollateral => instructions::deposit_collateral::process(accounts, args, env),
        Tag::WithdrawCollateral => instructions::withdraw_collateral::process(accounts, args, env),
        Tag::Borrow => instructions::borrow::process(accounts, args, env),
        Tag::Repay => instructions::repay::process(accounts, args, env),
        Tag::DepositMargin => instructions::deposit_margin::process(accounts, args, env),
        Tag::WithdrawMargin => instructions::withdraw_margin::process(accounts, args, env),
        Tag::ClaimMargin => instructions::claim_margin::process(accounts, args, env),
        Tag::PlaceOrder => instructions::place_order::process(accounts, args, env),
        Tag::ReducePosition => instructions::reduce_position::process(accounts, args, env),
        Tag::CancelOrders => instructions::cancel_orders::process(accounts, args, env),
        Tag::WithdrawTokens => instructions::withdraw_tokens::process(accounts, args, env),
        Tag::CloseTokenAccount => instructions::close_token_account::process(accounts, args, env),
        Tag::WithdrawLamports => instructions::withdraw_lamports::process(accounts, args, env),
        Tag::ApplySettings => instructions::apply_settings::process(accounts, args, env),
        Tag::TopUpTrading => instructions::top_up_trading::process(accounts, args, env),
        Tag::RepayLending => instructions::repay_lending::process(accounts, args, env),
        Tag::ReturnExcess => instructions::return_excess::process(accounts, args, env),
        Tag::ReduceTrading => instructions::reduce_trading::process(accounts, args, env),
        Tag::FinishWithdrawal => instructions::finish_withdrawal::process(accounts, args, env),
    }
}
