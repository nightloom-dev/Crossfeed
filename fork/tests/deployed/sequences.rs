//! Random sequences of the program's instructions on its SBF build (ADR 0011; plan 3.5), the
//! invariants the fork can see checked after every step, and the owner's whole exit from a
//! state on the way and from the state each sequence ends in.
//!
//! The host runs sequences with the venues as an adversary (`programs/ballast/tests/
//! sequences.rs`): a CPI to a venue does nothing there, and the venues show what the sequence
//! draws. Here the venues are their mainnet programs and act for real: Kamino lends, takes and
//! returns, Phoenix fills, pays and queues, and each refuses what it refuses.
//!
//! A sequence starts from an account set up as one of the autopilot's tests sets one up
//! (`autopilot.rs`), then runs steps, each one of:
//! - an owner instruction, its amount drawn around what the account holds: none, a unit, a
//!   share, all of it or more; signed by the owner, or by a stranger in the owner's place, or
//!   the owner's with the stranger's token account as the destination;
//! - a remedy or `finish_withdrawal`, called by the keeper or by a stranger, `apply_settings`,
//!   or the keeper's round: each remedy in turn, then the crank and `finish_withdrawal`;
//! - a move of the world: Kamino's JLP price or Phoenix's mark prices, in bounds; time;
//!   Phoenix's crank, run by anyone; Phoenix's withdrawal budget, full or spent; tokens or
//!   lamports sent to the account. No liquidator runs here, so a move after which either
//!   venue could liquidate the account is held back.
//!
//! An instruction that fails leaves everything as it was (invariant 4): what the account holds
//! on both venues and in its token accounts, its state, and everyone's tokens and lamports but
//! the fee its payer paid. One that succeeds:
//! - invariants 1 and 2: no one but the owner gains a token or a lamport, and the owner only by
//!   an owner instruction: by `withdraw_tokens`, exactly what left the account. The account
//!   keeps its rent;
//! - invariant 6: the account's owner, number, bump and venues never change;
//! - invariants 3 and 7: `update_settings` puts a change that adds no risk in force at once and
//!   makes a riskier one wait the delay; `apply_settings` puts in force only a change that is
//!   due; nothing else touches the settings, and only the remedies that withdraw and
//!   `finish_withdrawal` touch the autopilot's record;
//! - the remedies: each only in `Protect`, as the rule decides on the health its event
//!   records, with its caller in the event; a top-up borrows and adds what it borrowed to the
//!   margin, a reduction grows no position, a repayment repays or records the withdrawal
//!   Phoenix queued;
//! - the envelope: after a borrow or a withdrawal of collateral, the debt within the borrow cap
//!   and the trigger, as Kamino itself values the obligation;
//! - events: at least one, each about the account, at the instruction's slot and time,
//!   numbered on from its count without a gap.
//!
//! And invariant 8: from one state drawn on the way and from the state a sequence ends in, the
//! owner's whole exit (`exit.rs` `everything`) takes every token and every lamport above the
//! rent out, the withdrawals in flight settled first.
//!
//! [`SEQUENCES_VAR`] sets how many sequences run, [`SEED_VAR`] the seed. A failure's output
//! names the seed, the sequence and each step it ran; the same seed runs the same sequences on
//! the same snapshot. `make fork-fuzz` runs the long run.

use std::collections::{BTreeMap, VecDeque};
use std::num::NonZeroU64;
use std::thread;

use ballast_fork::{Address, ForkError, KaminoReserve, Keypair, Receipt, Scale};
use ballast_fork::{Signer as _, keypair};
use ballast_math::{Action, Bps};
use ballast_program::events::{Header, Protected, WithdrawalFinished};
use ballast_program::instruction::Tag;
use ballast_program::instructions::finish_withdrawal::PAYOUT_WINDOW_SLOTS;
use ballast_program::state::{BallastAccount, SETTINGS_DELAY_SECONDS, SettingsData};
use ballast_program::venues::phoenix::address::{PHOENIX_USDC_MINT, USDC_MINT};
use ballast_program::venues::phoenix::reduce::price_limit;
use ballast_program::venues::trading::OrderSide;
use solana_instruction::error::InstructionError;
use solana_transaction_error::TransactionError;

use crate::account::{Ballast, SYMBOLS, address, compute_limit, compute_price, settings};
use crate::autopilot::{
    AT_THE_CAP, CLOSE_TO_THE_CAP, EXCESS_MARGIN, FAR_FROM_THE_CAP, Plan, crank_and_finish, decided,
    fill_withdraw_budget, keeper, set_up, uncross,
};
use crate::capabilities::Holdings;
use crate::client::{Places, TOKEN, amount, decode, events};
use crate::exit;
use crate::lifecycle::transfer;
use crate::trading::{BUY, SELL, market, order, wait};

/// Sets how many sequences run.
const SEQUENCES_VAR: &str = "BALLAST_FORK_SEQUENCES";
/// Sets the seed of the run.
const SEED_VAR: &str = "BALLAST_FORK_SEED";
/// How many sequences a run tries unless [`SEQUENCES_VAR`] says.
const SEQUENCES: u64 = 8;
/// The steps of a sequence.
const STEPS: u64 = 32;
/// The seed of a run unless [`SEED_VAR`] says.
const SEED: u64 = 0x0011_BA11_A575_EED5;
/// The accounts a sequence may start from.
const PLANS: [&Plan; 4] = [
    &FAR_FROM_THE_CAP,
    &AT_THE_CAP,
    &CLOSE_TO_THE_CAP,
    &EXCESS_MARGIN,
];
/// A borrow cap and a trigger some sequences start with: 60% of the collateral, and 70% of the
/// liquidation debt, which JLP's liquidation threshold puts below 60% of it.
const WIDE_CAP: u32 = 6_000;
const LOW_TRIGGER: u32 = 7_000;
/// One in Kamino's fixed point: values scaled by 2^60.
const SF_ONE: u128 = 1 << 60;
/// A price level's unit: basis points of the snapshot's price.
const LEVEL: u64 = 10_000;
/// How far Kamino's JLP price and Phoenix's mark prices may stray from the snapshot's, in
/// basis points, and move in one step. Within these, a move that would let either venue
/// liquidate the account is still held back ([`liquidatable`]): the owner may have withdrawn
/// margin down to the trading band's minimum before a rally.
const KAMINO_BOUNDS: (u64, u64) = (7_000, 12_000);
const KAMINO_STEP: u64 = 1_000;
const PHOENIX_BOUNDS: (u64, u64) = (9_000, 11_200);
const PHOENIX_STEP: u64 = 500;
/// A slot's length: what one more slot past a delay takes.
const SLOT_MILLIS: i64 = 400;
/// The settings delay, in slots, and one more.
const PAST_THE_DELAY: u64 = (SETTINGS_DELAY_SECONDS * 1_000 / SLOT_MILLIS + 1) as u64;
/// The slippage the owner's reductions take: 1%.
const REDUCTION_SLIPPAGE: u32 = 100;

/// A stream of draws from a seed (SplitMix64): a seed draws the same sequence again.
struct Draw(u64);

impl Draw {
    /// The next draw.
    fn next(&mut self) -> u64 {
        self.0 = self.0.wrapping_add(0x9E37_79B9_7F4A_7C15);
        let mut z = self.0;
        z = (z ^ (z >> 30)).wrapping_mul(0xBF58_476D_1CE4_E5B9);
        z = (z ^ (z >> 27)).wrapping_mul(0x94D0_49BB_1331_11EB);
        z ^ (z >> 31)
    }

    /// A number below `bound`, which is not zero.
    fn below(&mut self, bound: u64) -> u64 {
        self.next() % bound
    }

    /// True `percent` times in a hundred.
    fn chance(&mut self, percent: u64) -> bool {
        self.below(100) < percent
    }

    /// An index below `len`, which is not zero.
    fn index(&mut self, len: usize) -> usize {
        usize::try_from(self.below(len as u64)).unwrap()
    }

    /// One of `items`.
    fn pick<T: Copy>(&mut self, items: &[T]) -> T {
        items[self.index(items.len())]
    }

    /// An amount around `held`: none, a unit, all of it, more than it, or a share of it.
    fn around(&mut self, held: u64) -> u64 {
        match self.below(10) {
            0 => 0,
            1 => 1,
            2 => held,
            3 => held + 1 + self.below(held / 10 + 1),
            _ => 1 + self.below(held.max(1)),
        }
    }

    /// A price level a step from `level`, within `bounds`, or a jump to one of them: a crash
    /// or a rally at once.
    fn level(&mut self, level: u64, step: u64, (low, high): (u64, u64)) -> u64 {
        if self.chance(30) {
            return self.pick(&[low, high]);
        }
        let moved = level + self.below(2 * step + 1);
        moved.saturating_sub(step).clamp(low, high)
    }
}

/// Who signs or calls.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Party {
    Owner,
    Keeper,
    Stranger,
    /// Whoever applies due settings: `send_unsigned`'s signer.
    Anyone,
}

/// The parties other than the owner, in the order [`Seen`] keeps their holdings.
const OTHERS: [Party; 3] = [Party::Keeper, Party::Stranger, Party::Anyone];

/// `party`'s keypair. The owner's is the account's own.
fn signer(ballast: &Ballast, party: Party) -> Keypair {
    match party {
        Party::Owner => ballast.owner.insecure_clone(),
        Party::Keeper => keeper(),
        Party::Stranger => keypair("sequences: stranger"),
        Party::Anyone => keypair("anyone"),
    }
}

/// How an owner instruction is signed.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Signed {
    /// By the owner, as its client does.
    Owner,
    /// By a stranger in the owner's place: refused.
    StrangerInPlace,
    /// By the owner, a withdrawal's destination the stranger's token account: refused.
    ToTheStranger,
}

/// A move of the world between two instructions.
#[derive(Clone, Copy, Debug)]
enum Move {
    /// Kamino's JLP price to a level, in basis points of the snapshot's.
    Kamino(u64),
    /// Phoenix's mark prices to a level, the books uncrossed after or not.
    Phoenix(u64, bool),
    /// Slots pass, the venues' prices restamped.
    Wait(u64),
    /// Anyone runs Phoenix's crank for the trader's request.
    Crank,
    /// Phoenix's withdrawal budget full, or spent.
    Budget(bool),
    /// Tokens of the mint at an index of [`mints`] sent to the account.
    Tokens(usize, u64),
    /// Lamports sent to the account.
    Lamports(u64),
}

/// A step of a sequence.
#[derive(Clone, Debug)]
enum Step {
    /// An owner instruction; for `withdraw_tokens`, the index of its mint in [`mints`].
    Owner {
        tag: Tag,
        places: Places,
        args: Vec<u8>,
        signed: Signed,
        mint: Option<usize>,
    },
    /// A permissionless instruction, called by `caller`; `finish_withdrawal` after Phoenix's
    /// crank in the same transaction if `crank`.
    Anyone {
        tag: Tag,
        caller: Party,
        crank: bool,
    },
    /// A move of the world.
    Move(Move),
}

impl Step {
    /// What the tally counts this step as.
    fn name(&self) -> &'static str {
        match self {
            Self::Owner { tag, .. } | Self::Anyone { tag, .. } => tag.name(),
            Self::Move(_) => "a move of the world",
        }
    }
}

/// The owner instructions a sequence draws from, some more often than others.
const OWNERS: [Tag; 17] = [
    Tag::DepositCollateral,
    Tag::WithdrawCollateral,
    Tag::Borrow,
    Tag::Repay,
    Tag::DepositMargin,
    Tag::WithdrawMargin,
    Tag::ClaimMargin,
    Tag::PlaceOrder,
    Tag::PlaceOrder,
    Tag::ReducePosition,
    Tag::ReducePosition,
    Tag::CancelOrders,
    Tag::WithdrawTokens,
    Tag::CloseTokenAccount,
    Tag::WithdrawLamports,
    Tag::UpdateSettings,
    Tag::UpdateSettings,
];

/// The permissionless instructions a sequence draws from.
const PERMISSIONLESS: [Tag; 7] = [
    Tag::TopUpTrading,
    Tag::RepayLending,
    Tag::ReturnExcess,
    Tag::ReduceTrading,
    Tag::FinishWithdrawal,
    Tag::FinishWithdrawal,
    Tag::ApplySettings,
];

/// An account in a sequence, and where the sequence moved the venues' prices.
struct World {
    ballast: Ballast,
    /// Kamino's JLP price, in basis points of the snapshot's.
    kamino: u64,
    /// Phoenix's mark prices, in basis points of the snapshot's.
    phoenix: u64,
}

/// The mints of the account's token accounts: JLP, USDC and Phoenix's USDC.
fn mints(ballast: &Ballast) -> [[u8; 32]; 3] {
    let jlp = ballast
        .places
        .get("collateral_liquidity_mint")
        .unwrap()
        .to_bytes();
    [jlp, USDC_MINT, PHOENIX_USDC_MINT]
}

/// `party`'s associated token account of `mint`.
fn wallet_of(ballast: &Ballast, party: Party, mint: &[u8; 32]) -> Address {
    let holder = signer(ballast, party).pubkey();
    ballast.fork.token_account(&holder, &address(mint)).unwrap()
}

/// An account set up as one of [`PLANS`] says. The owner and the stranger hold token accounts
/// of each mint, the stranger's empty, every party SOL for its fees, and Phoenix's withdrawal
/// budget is full or spent.
fn start(name: &str, draw: &mut Draw) -> World {
    let mut ballast = set_up(name, draw.pick(&PLANS));
    for mint in mints(&ballast) {
        let owner = ballast.owner.pubkey();
        let held = ballast.fork.token_balance(&owner, &address(&mint)).unwrap();
        ballast
            .fork
            .set_token_balance(&owner, &address(&mint), held)
            .unwrap();
        let stranger = signer(&ballast, Party::Stranger).pubkey();
        ballast
            .fork
            .set_token_balance(&stranger, &address(&mint), 0)
            .unwrap();
    }
    for party in OTHERS {
        let keypair = signer(&ballast, party);
        ballast.fund_keeper(&keypair);
    }
    // A third of the time, a borrow cap above what the trigger allows: the trigger, not the
    // cap, then bounds the owner's borrows and withdrawals of collateral.
    if draw.chance(33) {
        let wider = SettingsData {
            borrow_cap_ltv: WIDE_CAP.into(),
            lending_trigger: LOW_TRIGGER.into(),
            ..ballast.state().settings
        };
        ballast
            .send(
                Tag::UpdateSettings,
                &Places::new(),
                bytemuck::bytes_of(&wider),
            )
            .unwrap();
        wait(&mut ballast.fork, PAST_THE_DELAY);
        ballast
            .send_as(&keeper(), Tag::ApplySettings, &Places::new())
            .unwrap();
        assert_eq!(ballast.state().settings, wider, "the wider cap in force");
    }
    // Phoenix's budget spent half the time, so that withdrawals queue from the start.
    if draw.chance(50) {
        ballast.fork.phoenix().set_withdraw_budget(0).unwrap();
    }
    World {
        ballast,
        kamino: LEVEL,
        phoenix: LEVEL,
    }
}

/// The keeper's round, as `apps/keeper` runs one: settings that are due, each remedy, then the
/// crank and `finish_withdrawal`.
const ROUND: [Tag; 6] = [
    Tag::ApplySettings,
    Tag::TopUpTrading,
    Tag::RepayLending,
    Tag::ReturnExcess,
    Tag::ReduceTrading,
    Tag::FinishWithdrawal,
];

/// A borrow: around the room under the borrow cap, under the trigger, or a few thousand
/// dollars.
fn borrowed(ballast: &Ballast, draw: &mut Draw) -> u64 {
    let [cap, trigger] = borrowing_room(ballast);
    let near = draw.pick(&[cap, trigger, 3_000 * TOKEN]);
    draw.around(near)
}

/// What the owner may borrow before each bound of the lending envelope, in base units of
/// USDC at a dollar each, as Kamino values the obligation: under the borrow cap, and under the
/// trigger. The program refuses a borrow past either, so a sequence draws borrows around
/// both.
fn borrowing_room(ballast: &Ballast) -> [u64; 2] {
    let obligation = ballast.places.get("obligation").unwrap();
    if ballast.fork.account(&obligation).is_none() {
        return [0, 0];
    }
    let mut fork = ballast.fork.clone();
    let read = fork.kamino().obligation(obligation).unwrap();
    let health = fork.kamino().health(&read).unwrap();
    let settings = ballast.state().settings;
    let room = |ratio: u32, of: u128| {
        let allowed = of * u128::from(ratio) / u128::from(LEVEL);
        let room = allowed.saturating_sub(health.debt_value_sf) * u128::from(TOKEN) / SF_ONE;
        u64::try_from(room).unwrap_or(u64::MAX)
    };
    [
        room(settings.borrow_cap_ltv.get(), health.collateral_value_sf),
        room(settings.lending_trigger.get(), health.liquidation_limit_sf),
    ]
}

/// The next steps, drawn from the world as it is: one, or the keeper's round.
fn next_steps(world: &mut World, draw: &mut Draw) -> Vec<Step> {
    match draw.below(100) {
        0..45 => vec![
            taking_the_payout(&world.ballast, draw)
                .unwrap_or_else(|| owners_step(&mut world.ballast, draw)),
        ],
        45..55 => ROUND
            .iter()
            .map(|&tag| Step::Anyone {
                tag,
                caller: if tag == Tag::ApplySettings {
                    Party::Anyone
                } else {
                    Party::Keeper
                },
                crank: true,
            })
            .collect(),
        55..72 => {
            let tag = draw.pick(&PERMISSIONLESS);
            let caller = if tag == Tag::ApplySettings {
                Party::Anyone
            } else if draw.chance(80) {
                Party::Keeper
            } else {
                Party::Stranger
            };
            vec![Step::Anyone {
                tag,
                caller,
                crank: draw.chance(50),
            }]
        }
        _ => vec![Step::Move(world_move(world, draw))],
    }
}

/// Half the time Phoenix has paid the autopilot's withdrawal into the account and no one has
/// finished it yet, the owner takes the payout first: the next finish notes it missed, and the
/// record then waits out its window (T-42).
fn taking_the_payout(ballast: &Ballast, draw: &mut Draw) -> Option<Step> {
    let paid = ballast.balance(&PHOENIX_USDC_MINT);
    if ballast.state().withdrawal.get().is_none() || paid == 0 || !draw.chance(50) {
        return None;
    }
    let mints = mints(ballast);
    let at = mints.iter().position(|mint| *mint == PHOENIX_USDC_MINT)?;
    Some(Step::Owner {
        tag: Tag::WithdrawTokens,
        places: Places::new()
            .with("source", ballast.token_account(&PHOENIX_USDC_MINT))
            .with(
                "destination",
                wallet_of(ballast, Party::Owner, &PHOENIX_USDC_MINT),
            ),
        args: amount(paid),
        signed: Signed::Owner,
        mint: Some(at),
    })
}

/// An owner instruction, its amount drawn around what the account holds.
fn owners_step(ballast: &mut Ballast, draw: &mut Draw) -> Step {
    let tag = draw.pick(&OWNERS);
    let mints = mints(ballast);
    let mut places = Places::new();
    let mut mint = None;
    let args = match tag {
        Tag::DepositCollateral => amount(draw.around(ballast.balance(&mints[0]))),
        Tag::WithdrawCollateral => amount(if draw.chance(10) {
            u64::MAX
        } else {
            draw.around(2_000 * TOKEN)
        }),
        Tag::Borrow => amount(borrowed(ballast, draw)),
        Tag::Repay => {
            let owed = crate::autopilot::debt(ballast);
            amount(if draw.chance(10) {
                u64::MAX
            } else {
                draw.around(owed)
            })
        }
        Tag::DepositMargin => amount(draw.around(ballast.balance(&USDC_MINT))),
        Tag::WithdrawMargin => amount(draw.around(exit::withdrawable(ballast))),
        Tag::PlaceOrder => {
            let symbol = draw.pick(&SYMBOLS);
            let (on, mark, tick_size) = market(ballast, symbol);
            places = on;
            let side = draw.pick(&[BUY, SELL]);
            let lots = draw.around(3_000 * TOKEN) / (mark * tick_size);
            let limit = if side == BUY {
                mark * 11 / 10
            } else {
                mark * 9 / 10
            };
            order(side, lots, limit)
        }
        Tag::ReducePosition => {
            let symbol = draw.pick(&SYMBOLS);
            let (on, _, _) = market(ballast, symbol);
            places = on;
            let trader = ballast.trader();
            let position = ballast.fork.phoenix().position(&trader, symbol).unwrap();
            let reducing = if position > 0 { SELL } else { BUY };
            let side = if draw.chance(85) {
                reducing
            } else {
                draw.pick(&[BUY, SELL])
            };
            let book = ballast.fork.phoenix().market(symbol).unwrap();
            let index = ballast.fork.phoenix().bbo(&book).unwrap().index_price_ticks;
            let toward = if side == BUY {
                OrderSide::Buy
            } else {
                OrderSide::Sell
            };
            let limit = price_limit(toward, index, Bps::new(REDUCTION_SLIPPAGE));
            order(side, draw.around(position.unsigned_abs()), limit)
        }
        Tag::CancelOrders => {
            let (on, _, _) = market(ballast, draw.pick(&SYMBOLS));
            places = on;
            Vec::new()
        }
        Tag::WithdrawTokens => {
            let at = draw.index(mints.len());
            mint = Some(at);
            let held = ballast.balance(&mints[at]);
            places = Places::new()
                .with("source", ballast.token_account(&mints[at]))
                .with("destination", wallet_of(ballast, Party::Owner, &mints[at]));
            amount(if draw.chance(10) {
                u64::MAX
            } else {
                draw.around(held)
            })
        }
        Tag::CloseTokenAccount => {
            let closed = draw.pick(&mints);
            places = Places::new().with("token_account", ballast.token_account(&closed));
            Vec::new()
        }
        Tag::UpdateSettings => {
            let drawn = drawn_settings(ballast.state().settings, draw);
            bytemuck::bytes_of(&drawn).to_vec()
        }
        _ => Vec::new(),
    };
    let signed = match draw.below(100) {
        0..10 => Signed::StrangerInPlace,
        10..20 if tag == Tag::WithdrawTokens => Signed::ToTheStranger,
        _ => Signed::Owner,
    };
    Step::Owner {
        tag,
        places,
        args,
        signed,
        mint,
    }
}

/// Settings a step from `current`: the defaults again, or one field changed, to a value that
/// may add risk, take it away, or be invalid.
fn drawn_settings(current: SettingsData, draw: &mut Draw) -> SettingsData {
    let mut drawn = current;
    match draw.below(9) {
        0 => drawn = settings(),
        1 => drawn.mode = draw.pick(&[0, 1, 2, 2, 2]),
        2 => drawn.deleverage_order = draw.pick(&[0, 1]),
        3 => drawn.borrow_cap_ltv = draw.pick(&[3_000_u32, 4_000, 5_000, 6_000, 9_000]).into(),
        4 => drawn.trading_min = draw.pick(&[40_000_u32, 60_000, 80_000]).into(),
        5 => drawn.trading_max = draw.pick(&[120_000_u32, 150_000, 200_000]).into(),
        6 => drawn.lending_trigger = draw.pick(&[7_000_u32, 7_500, 8_000]).into(),
        7 => drawn.max_slippage = draw.pick(&[0_u32, 50, 100, 500]).into(),
        _ => drawn.return_threshold = draw.pick(&[0_i64, 50_000_000, 500_000_000]).into(),
    }
    drawn
}

/// A move of the world.
fn world_move(world: &mut World, draw: &mut Draw) -> Move {
    match draw.below(10) {
        0 | 1 => Move::Kamino(draw.level(world.kamino, KAMINO_STEP, KAMINO_BOUNDS)),
        2 | 3 => Move::Phoenix(
            draw.level(world.phoenix, PHOENIX_STEP, PHOENIX_BOUNDS),
            draw.chance(80),
        ),
        4 | 5 => Move::Wait(match draw.below(5) {
            0 => 1 + draw.below(50),
            1 => 50 + draw.below(1_000),
            _ => PAST_THE_DELAY,
        }),
        6 => Move::Crank,
        7 => Move::Budget(draw.chance(50)),
        8 => Move::Tokens(draw.index(3), 1 + draw.below(1_000 * TOKEN)),
        _ => Move::Lamports(1 + draw.below(1_000_000_000)),
    }
}

/// Moves the world. A move may fail, as Phoenix's crank does with nothing to pay: the world
/// is then as it was.
fn apply(world: &mut World, moved: Move) {
    let ballast = &mut world.ballast;
    match moved {
        Move::Kamino(level) => {
            let scale = Scale::ratio(level, NonZeroU64::new(world.kamino).unwrap());
            ballast
                .fork
                .kamino()
                .scale_price(KaminoReserve::Jlp, scale)
                .unwrap();
            world.kamino = level;
        }
        Move::Phoenix(level, uncrossed) => {
            let scale = Scale::ratio(level, NonZeroU64::new(world.phoenix).unwrap());
            ballast.fork.phoenix().scale_mark_prices(scale).unwrap();
            world.phoenix = level;
            if uncrossed {
                uncross(ballast);
            }
        }
        Move::Wait(slots) => wait(&mut ballast.fork, slots),
        Move::Crank => {
            let trader = ballast.trader();
            let stranger = signer(ballast, Party::Stranger);
            let wrapped = ballast.token_account(&PHOENIX_USDC_MINT);
            let crank = ballast
                .fork
                .phoenix()
                .consume_withdraw_queue_instruction(&trader, wrapped)
                .unwrap();
            let create = ballast.create_token_account(&stranger.pubkey(), &PHOENIX_USDC_MINT);
            let instructions = [compute_limit(), compute_price(), create, crank];
            let _cranked = ballast
                .fork
                .send_versioned(&stranger, &instructions, &[], &[]);
        }
        Move::Budget(full) => {
            if full {
                fill_withdraw_budget(ballast);
            } else {
                ballast.fork.phoenix().set_withdraw_budget(0).unwrap();
            }
        }
        Move::Tokens(at, sent) => {
            let mint = mints(ballast)[at];
            let held = ballast.balance(&mint);
            ballast.fund(&mint, held + sent);
        }
        Move::Lamports(sent) => {
            let stranger = signer(ballast, Party::Stranger);
            let gift = transfer(stranger.pubkey(), ballast.account, sent);
            ballast
                .fork
                .send_versioned(&stranger, &[gift], &[], &[])
                .unwrap();
        }
    }
}

/// The venue that could liquidate the account, if one could, as its own view says: Kamino's of
/// the obligation, Phoenix's of the trader. No liquidator runs on the fork, so a move of the
/// world that would let one in is held back: past that line, the account is the liquidator's,
/// and what the owner's exit can do there is T-60's question, not the sequences'.
fn liquidatable(ballast: &Ballast) -> Option<&'static str> {
    let mut fork = ballast.fork.clone();
    let obligation = ballast.places.get("obligation").unwrap();
    if fork.account(&obligation).is_some() {
        let read = fork.kamino().obligation(obligation).unwrap();
        if fork.kamino().health(&read).unwrap().is_liquidatable() {
            return Some("Kamino");
        }
    }
    let margin = fork.phoenix().margin(ballast.trader().address).unwrap();
    (margin.is_liquidatable != 0).then_some("Phoenix")
}

/// Sends an instruction step; `None` for a move.
fn send(ballast: &mut Ballast, step: &Step) -> Option<Result<Receipt, ForkError>> {
    match step {
        Step::Owner {
            tag,
            places,
            args,
            signed,
            mint,
        } => Some(match signed {
            Signed::Owner => ballast.send(*tag, places, args),
            Signed::StrangerInPlace => {
                let stranger = signer(ballast, Party::Stranger);
                let theirs = places.clone().with("owner", stranger.pubkey());
                let instruction = ballast.instruction(*tag, &theirs, args);
                let instructions = [compute_limit(), compute_price(), instruction];
                ballast
                    .fork
                    .send_versioned(&stranger, &instructions, &[], &[])
            }
            Signed::ToTheStranger => {
                let at = mint.expect("only a withdrawal of tokens has a destination");
                let destination = wallet_of(ballast, Party::Stranger, &mints(ballast)[at]);
                let theirs = places.clone().with("destination", destination);
                ballast.send(*tag, &theirs, args)
            }
        }),
        Step::Anyone { tag, caller, crank } => {
            let keypair = signer(ballast, *caller);
            Some(match tag {
                Tag::ApplySettings => ballast.send_unsigned(Tag::ApplySettings),
                Tag::FinishWithdrawal => {
                    let payout = Places::new()
                        .with("payout_account", ballast.token_account(&PHOENIX_USDC_MINT));
                    if *crank {
                        crank_and_finish(ballast, &keypair, &payout)
                    } else {
                        ballast.send_as(&keypair, *tag, &payout)
                    }
                }
                _ => ballast.send_as(&keypair, *tag, &Places::new()),
            })
        }
        Step::Move(_) => None,
    }
}

/// Who pays a step's fee.
fn payer(step: &Step) -> Party {
    match step {
        Step::Owner {
            signed: Signed::StrangerInPlace,
            ..
        }
        | Step::Move(_) => Party::Stranger,
        Step::Owner { .. } => Party::Owner,
        Step::Anyone { caller, .. } => *caller,
    }
}

/// What the checks compare before and after a step.
#[derive(Debug, PartialEq, Eq)]
struct Seen {
    /// What the account holds on both venues and in its token accounts, and its events.
    holdings: Holdings,
    /// Its state.
    state: BallastAccount,
    /// Its token accounts' balances, by [`mints`].
    tokens: [u64; 3],
    /// Its lamports.
    lamports: u64,
    /// The owner's tokens, by [`mints`], and lamports.
    owners: ([u64; 3], u64),
    /// The others' tokens and lamports, by [`OTHERS`].
    others: [([u64; 3], u64); 3],
}

impl Seen {
    /// The world as it is.
    fn of(ballast: &mut Ballast) -> Self {
        let mints = mints(ballast);
        let holding = |ballast: &Ballast, party: Party| {
            let holder = signer(ballast, party).pubkey();
            let tokens = mints.map(|mint| {
                ballast
                    .fork
                    .token_balance(&holder, &address(&mint))
                    .unwrap()
            });
            (tokens, ballast.lamports(&holder))
        };
        Self {
            holdings: Holdings::of(ballast),
            state: ballast.state(),
            tokens: mints.map(|mint| ballast.balance(&mint)),
            lamports: ballast.lamports(&ballast.account),
            owners: holding(ballast, Party::Owner),
            others: OTHERS.map(|party| holding(ballast, party)),
        }
    }

    /// `party`'s lamports.
    fn lamports_of(&self, party: Party) -> u64 {
        match party {
            Party::Owner => self.owners.1,
            Party::Keeper => self.others[0].1,
            Party::Stranger => self.others[1].1,
            Party::Anyone => self.others[2].1,
        }
    }

    /// The same, without `party`'s lamports: what a fee changes.
    fn without_fees_of(mut self, party: Party) -> Self {
        match party {
            Party::Owner => self.owners.1 = 0,
            Party::Keeper => self.others[0].1 = 0,
            Party::Stranger => self.others[1].1 = 0,
            Party::Anyone => self.others[2].1 = 0,
        }
        self
    }
}

/// How often each instruction succeeded and was refused, over a run.
#[derive(Debug, Default)]
struct Tally(BTreeMap<&'static str, (u64, u64)>);

impl Tally {
    /// Counts `name`'s outcome.
    fn count(&mut self, name: &'static str, landed: bool) {
        let (succeeded, refused) = self.0.entry(name).or_default();
        if landed {
            *succeeded += 1;
        } else {
            *refused += 1;
        }
    }

    /// Adds `other`'s counts.
    fn merge(&mut self, other: Self) {
        for (name, (succeeded, refused)) in other.0 {
            let counts = self.0.entry(name).or_default();
            counts.0 += succeeded;
            counts.1 += refused;
        }
    }
}

/// Runs sequence `number` of the run with `seed`.
fn sequence(seed: u64, number: u64, tally: &mut Tally) {
    let mut draw = Draw(seed ^ number.wrapping_mul(0xD1B5_4A32_D192_ED03));
    let name = format!("sequences: {number}");
    let mut world = start(&name, &mut draw);
    let exit_at = draw.below(STEPS);
    println!("seed {seed:#x}, sequence {number}: the exit from step {exit_at}");
    let mut drawn = VecDeque::new();
    for at in 0..STEPS {
        if at == exit_at {
            exits(&mut world.ballast, &format!("sequence {number}, step {at}"));
        }
        if drawn.is_empty() {
            drawn.extend(next_steps(&mut world, &mut draw));
        }
        let step = drawn.pop_front().unwrap();
        let before = Seen::of(&mut world.ballast);
        let (landed, outcome) = match send(&mut world.ballast, &step) {
            None => {
                let Step::Move(moved) = step else {
                    unreachable!()
                };
                let kept = (world.ballast.fork.clone(), world.kamino, world.phoenix);
                apply(&mut world, moved);
                match liquidatable(&world.ballast) {
                    None => println!("  {number}.{at}. {moved:?}"),
                    Some(venue) => {
                        (world.ballast.fork, world.kamino, world.phoenix) = kept;
                        println!("  {number}.{at}. {moved:?}: held back, {venue} could liquidate");
                    }
                }
                continue;
            }
            Some(Ok(receipt)) => {
                let after = Seen::of(&mut world.ballast);
                check(&world.ballast, &step, &before, &after, &receipt);
                (true, "landed".to_owned())
            }
            Some(Err(error)) => {
                let after = Seen::of(&mut world.ballast);
                refused(&step, before, after, &error);
                (false, refusal(&error))
            }
        };
        println!("  {number}.{at}. {outcome}: {step:?}");
        tally.count(step.name(), landed);
    }
    exits(&mut world.ballast, &format!("sequence {number}, the end"));
}

/// How a step was refused: the code of the instruction's error, or the fork's error.
fn refusal(error: &ForkError) -> String {
    match error {
        ForkError::Transaction {
            error: TransactionError::InstructionError(at, InstructionError::Custom(code)),
            ..
        } => format!("refused by instruction {at} with {code:#x}"),
        other => format!("refused: {other}"),
    }
}

/// The owner's whole exit from where `ballast` is, on a copy of its fork: the sequence goes on
/// from where it was.
fn exits(ballast: &mut Ballast, case: &str) {
    let (fork, places) = (ballast.fork.clone(), ballast.places.clone());
    let exit = exit::everything(ballast);
    exit.print(case);
    (ballast.fork, ballast.places) = (fork, places);
}

/// Invariant 4: a refused instruction leaves everything as it was but its payer's fee. A step
/// signed by anyone but the owner in the owner's place, or that sends the owner's tokens to
/// anyone else, is refused.
fn refused(step: &Step, before: Seen, after: Seen, error: &ForkError) {
    let payer = payer(step);
    assert!(
        after.lamports_of(payer) <= before.lamports_of(payer),
        "{step:?}: its payer gained"
    );
    assert_eq!(
        after.without_fees_of(payer),
        before.without_fees_of(payer),
        "{step:?} was refused ({error:?}), and something moved"
    );
}

/// The invariants of an instruction that succeeded.
fn check(ballast: &Ballast, step: &Step, before: &Seen, after: &Seen, receipt: &Receipt) {
    let (tag, by_the_owner) = match step {
        Step::Owner { tag, signed, .. } => {
            assert_eq!(
                *signed,
                Signed::Owner,
                "{step:?}: the owner did not sign alone, and it landed"
            );
            (*tag, true)
        }
        Step::Anyone { tag, .. } => (*tag, false),
        Step::Move(_) => unreachable!(),
    };
    let name = tag.name();
    check_events(ballast, before, after, receipt, name);
    check_identity(before, after, name);
    check_money(ballast, step, before, after, by_the_owner);
    check_settings(ballast, step, before, after);
    let record = matches!(
        tag,
        Tag::RepayLending | Tag::ReturnExcess | Tag::FinishWithdrawal
    );
    if !record {
        assert_eq!(
            after.state.withdrawal, before.state.withdrawal,
            "{name} changed the autopilot's record"
        );
    }
    match step {
        Step::Anyone { .. } if tag == Tag::FinishWithdrawal => {
            assert!(
                before.holdings.recorded.is_some(),
                "{name} with no record of the autopilot's"
            );
            assert!(
                after.holdings.recorded.is_none()
                    || after.holdings.recorded == before.holdings.recorded,
                "{name} changed the record but by clearing it"
            );
            check_payout_window(ballast, before, after, receipt, name);
        }
        Step::Anyone { caller, .. } if tag != Tag::ApplySettings => {
            let caller = signer(ballast, *caller).pubkey();
            check_remedy(ballast, tag, caller, before, after, receipt);
        }
        _ => {}
    }
    match tag {
        Tag::Borrow | Tag::WithdrawCollateral => check_lending_envelope(ballast, after, name),
        Tag::WithdrawMargin | Tag::PlaceOrder => check_trading_envelope(ballast, after, name),
        _ => {}
    }
    if tag == Tag::WithdrawMargin {
        assert_eq!(
            before.state.withdrawal.get(),
            None,
            "{name} landed while the autopilot's withdrawal was recorded"
        );
    }
}

/// A record cleared without the payout: only once the window since the payout was first
/// missed has passed (ADR 0009). Within it, the payout may still come.
fn check_payout_window(
    ballast: &Ballast,
    before: &Seen,
    after: &Seen,
    receipt: &Receipt,
    name: &str,
) {
    if after.state.withdrawal.get().is_some() {
        return;
    }
    let record = before.state.withdrawal.get().expect("a record to finish");
    let emitted = events(receipt);
    let seq = before.state.event_count.get() + 1;
    let finished: WithdrawalFinished = decode(&emitted[0], ballast.account, seq);
    if finished.unwrapped.get() != 0 {
        return;
    }
    let since = record
        .unpaid_since
        .unwrap_or_else(|| panic!("{name} cleared the record without the payout, never missed"));
    let waited = ballast.fork.clock().slot.saturating_sub(since);
    assert!(
        waited >= PAYOUT_WINDOW_SLOTS,
        "{name} cleared the record without the payout {waited} slots after it was missed"
    );
}

/// Events: at least one, each about the account, at the instruction's slot and time, numbered
/// on from its count without a gap.
fn check_events(ballast: &Ballast, before: &Seen, after: &Seen, receipt: &Receipt, name: &str) {
    let emitted = events(receipt);
    assert_ne!(emitted.len(), 0, "{name} emitted no event");
    let count = before.state.event_count.get();
    assert_eq!(
        after.state.event_count.get(),
        count + emitted.len() as u64,
        "{name}: the count of events"
    );
    let clock = ballast.fork.clock();
    for (event, seq) in emitted.iter().zip(count + 1..) {
        let header: Header = bytemuck::pod_read_unaligned(&event[..size_of::<Header>()]);
        assert_eq!(
            Address::new_from_array(header.account),
            ballast.account,
            "{name}: an event about another account"
        );
        assert_eq!(header.seq.get(), seq, "{name}: a gap in the events");
        assert_eq!(header.slot.get(), clock.slot, "{name}");
        assert_eq!(header.unix_timestamp.get(), clock.unix_timestamp, "{name}");
    }
}

/// Invariant 6: the account's owner, number, bump and venues never change.
fn check_identity(before: &Seen, after: &Seen, name: &str) {
    let mut kept = after.state;
    kept.settings = before.state.settings;
    kept.pending = before.state.pending;
    kept.event_count = before.state.event_count;
    kept.withdrawal = before.state.withdrawal;
    assert_eq!(kept, before.state, "{name} changed what never changes");
}

/// Invariants 1 and 2: no one but the owner gains a token or a lamport, and the owner only by
/// an owner instruction; `withdraw_tokens` gives the owner exactly what left the account. The
/// account keeps its rent.
fn check_money(ballast: &Ballast, step: &Step, before: &Seen, after: &Seen, by_the_owner: bool) {
    let name = step.name();
    for ((party, (tokens, lamports)), (_, lamports_before)) in
        OTHERS.iter().zip(&after.others).zip(&before.others)
    {
        assert_eq!(*tokens, [0; 3], "{name}: {party:?} holds tokens");
        assert!(
            lamports <= lamports_before,
            "{name}: {party:?} gained lamports"
        );
    }
    let rent = ballast
        .fork
        .svm()
        .minimum_balance_for_rent_exemption(BallastAccount::LEN);
    assert!(after.lamports >= rent, "{name} took the account's rent");
    if !by_the_owner {
        assert_eq!(
            after.owners, before.owners,
            "{name} moved the owner's money"
        );
        return;
    }
    if let Step::Owner {
        tag: Tag::WithdrawTokens,
        mint: Some(at),
        ..
    } = step
    {
        let gained = after.owners.0[*at] - before.owners.0[*at];
        let left = before.tokens[*at] - after.tokens[*at];
        assert_eq!(
            gained, left,
            "{name}: what the owner gained left the account"
        );
        for other in (0..3).filter(|other| other != at) {
            assert_eq!(after.owners.0[other], before.owners.0[other], "{name}");
        }
    } else {
        assert_eq!(
            after.owners.0, before.owners.0,
            "{name} moved the owner's tokens"
        );
    }
}

/// Invariants 3 and 7: `update_settings` puts a change that adds no risk in force at once and
/// makes a riskier one wait the delay, `apply_settings` puts in force only what is due, and
/// nothing else touches the settings.
fn check_settings(ballast: &Ballast, step: &Step, before: &Seen, after: &Seen) {
    let now = ballast.fork.clock().unix_timestamp;
    let (settings, pending) = (after.state.settings, after.state.pending.get());
    match step {
        Step::Owner {
            tag: Tag::UpdateSettings,
            args,
            ..
        } => {
            let new: SettingsData = bytemuck::pod_read_unaligned(args);
            let current = before.state.settings.settings().unwrap();
            if current.is_risk_increase_to(&new.settings().unwrap()) {
                assert_eq!(settings, before.state.settings, "a riskier change in force");
                assert_eq!(
                    pending,
                    Some((new, now + SETTINGS_DELAY_SECONDS)),
                    "a riskier change not pending for the delay"
                );
            } else {
                assert_eq!(settings, new, "a change that adds no risk waits");
                assert_eq!(pending, None, "a pending change outlived a safer one");
            }
        }
        Step::Anyone {
            tag: Tag::ApplySettings,
            ..
        } => {
            let (applied, due) = before
                .state
                .pending
                .get()
                .expect("settings applied with none pending");
            assert!(due <= now, "settings applied before they were due");
            assert_eq!(
                settings, applied,
                "other settings applied than were pending"
            );
            assert_eq!(pending, None, "settings applied and still pending");
        }
        _ => {
            assert_eq!(
                (settings, pending),
                (before.state.settings, before.state.pending.get()),
                "{} touched the settings",
                step.name()
            );
        }
    }
}

/// The remedies: each only in `Protect`, as the rule decides on the health its event records,
/// with its caller in the event; a top-up borrows and adds what it borrowed to the margin, a
/// reduction grows no position, a repayment repays or records the withdrawal Phoenix queued.
fn check_remedy(
    ballast: &Ballast,
    tag: Tag,
    caller: Address,
    before: &Seen,
    after: &Seen,
    receipt: &Receipt,
) {
    let name = tag.name();
    let emitted = events(receipt);
    let protected: Protected = decode(
        emitted.last().unwrap(),
        ballast.account,
        after.state.event_count.get(),
    );
    assert_eq!(protected.remedy, tag as u8, "{name}");
    assert_eq!(Address::new_from_array(protected.caller), caller, "{name}");
    let settings = before.state.settings;
    assert_eq!(settings.mode, 2, "{name} outside `Protect`");
    let action = decided(&protected.before, &settings);
    let ruled = matches!(
        (tag, action),
        (Tag::TopUpTrading, Action::TopUpTrading { .. })
            | (Tag::RepayLending, Action::RepayLending { .. })
            | (Tag::ReturnExcess, Action::ReturnExcess { .. })
            | (Tag::ReduceTrading, Action::ReduceTrading { .. })
    );
    assert!(ruled, "{name} where the rule decides {action:?}");
    let (was, is) = (&before.holdings, &after.holdings);
    let moved = protected.amount.get();
    match tag {
        Tag::TopUpTrading => {
            let added = i64::try_from(moved).unwrap();
            assert_eq!(is.margin, was.margin + added, "{name}: the margin");
            assert!(is.debt >= was.debt + moved, "{name}: the debt");
        }
        Tag::ReduceTrading => {
            // Above its minimum, the trader is reduced for the lending venue's sake, which
            // waits while the autopilot's withdrawal is in flight.
            let trading = &protected.before.trading;
            let (equity, maintenance) = (trading.equity.get(), trading.maintenance.get());
            let below = maintenance != 0
                && i128::from(equity) * i128::from(LEVEL)
                    < i128::from(maintenance) * i128::from(settings.trading_min.get());
            if !below {
                assert_eq!(
                    was.recorded, None,
                    "{name} for the lending venue while the autopilot's withdrawal was recorded"
                );
            }
            for (now, then) in is.positions.iter().zip(&was.positions) {
                assert!(
                    now.unsigned_abs() <= then.unsigned_abs() && now * then >= 0,
                    "{name} grew a position: {then} to {now}"
                );
            }
        }
        _ if protected.queued == 1 => {
            assert_eq!(is.recorded, Some((moved, tag as u8)), "{name}: the record");
            assert_eq!(is.queued, Some(moved), "{name}: the request");
        }
        _ => {
            assert_eq!(is.recorded, was.recorded, "{name}: the record");
            if was.debt > 0 {
                assert!(is.debt < was.debt, "{name} repaid nothing");
            }
        }
    }
}

/// The envelope on Kamino: after a borrow or a withdrawal of collateral, the debt within the
/// borrow cap and the trigger, as Kamino values the obligation, to a basis point.
fn check_lending_envelope(ballast: &Ballast, after: &Seen, name: &str) {
    let obligation = ballast.places.get("obligation").unwrap();
    if ballast.fork.account(&obligation).is_none() {
        return;
    }
    let mut fork = ballast.fork.clone();
    let read = fork.kamino().obligation(obligation).unwrap();
    let health = fork.kamino().health(&read).unwrap();
    let settings = after.state.settings;
    let within = |ratio: u32, of: u128| {
        health.debt_value_sf * u128::from(LEVEL) <= (u128::from(ratio) + 1) * of
    };
    assert!(
        within(settings.borrow_cap_ltv.get(), health.collateral_value_sf),
        "{name} left the debt above the borrow cap: {health:?}"
    );
    assert!(
        within(settings.lending_trigger.get(), health.liquidation_limit_sf),
        "{name} left the debt above the trigger: {health:?}"
    );
}

/// The envelope on Phoenix: after a margin withdrawal or an order, in every mode, equity over
/// maintenance margin not below the band's minimum, as Phoenix's own view computes them, to a
/// basis point. A trader with no requirement is never below.
fn check_trading_envelope(ballast: &Ballast, after: &Seen, name: &str) {
    let mut fork = ballast.fork.clone();
    let margin = fork.phoenix().margin(ballast.trader().address).unwrap();
    let equity = i128::from(margin.effective_collateral_quote_lots);
    let maintenance = i128::from(margin.maintenance_margin_quote_lots);
    let min = i128::from(after.state.settings.trading_min.get());
    assert!(
        maintenance == 0 || equity * i128::from(LEVEL) >= (min - 1) * maintenance,
        "{name} left the trader below the band's minimum: {margin:?}"
    );
}

/// A variable's number, decimal or `0x` hexadecimal, or `default`.
fn number(var: &str, default: u64) -> u64 {
    std::env::var(var).map_or(default, |value| {
        let parsed = match value.strip_prefix("0x") {
            Some(hex) => u64::from_str_radix(hex, 16),
            None => value.parse(),
        };
        parsed.unwrap_or_else(|error| panic!("{var}={value}: {error}"))
    })
}

/// Random sequences of owner instructions, remedies and moves of the world, every invariant
/// the fork can see checked after each step, and the owner's whole exit from a state on the
/// way and from the end. Prints how often each instruction landed and was refused.
///
/// Threat: T-81.
#[test]
#[ignore = "needs the mainnet snapshot and the SBF build: make fork-test"]
fn every_invariant_holds_after_every_step_on_the_fork() {
    let count = number(SEQUENCES_VAR, SEQUENCES);
    let seed = number(SEED_VAR, SEED);
    let workers = thread::available_parallelism()
        .map_or(1, std::num::NonZero::get)
        .min(usize::try_from(count).unwrap())
        .max(1);
    let mut tally = Tally::default();
    thread::scope(|scope| {
        let running: Vec<_> = (0..workers)
            .map(|worker| {
                scope.spawn(move || {
                    let mut tally = Tally::default();
                    for number in (worker as u64..count).step_by(workers) {
                        sequence(seed, number, &mut tally);
                    }
                    tally
                })
            })
            .collect();
        for worker in running {
            match worker.join() {
                Ok(counted) => tally.merge(counted),
                Err(panic) => std::panic::resume_unwind(panic),
            }
        }
    });
    println!("{count} sequences of {STEPS} steps, seed {seed:#x}: landed / refused");
    for (name, (succeeded, refused)) in &tally.0 {
        println!("  {name}: {succeeded} / {refused}");
    }
    let landed = |names: &[Tag]| {
        names
            .iter()
            .any(|tag| tally.0.get(tag.name()).is_some_and(|counts| counts.0 > 0))
    };
    assert!(landed(&OWNERS), "no owner instruction landed");
    assert!(
        tally.0.values().any(|counts| counts.1 > 0),
        "nothing was refused"
    );
}
