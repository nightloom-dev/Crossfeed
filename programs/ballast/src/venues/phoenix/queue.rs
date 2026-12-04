//! Phoenix's withdraw queue, read for the trader's requests (ADR 0009).
//!
//! Phoenix pays a withdrawal at once only while its budget covers it and nothing waits before
//! it; otherwise it queues the request, and its permissionless crank pays it later
//! (`docs/research/phoenix.md` 3.3). A trader has at most one request: a new one replaces it.
//! The autopilot reads the queue to count the trader's request as paid before Phoenix pays it,
//! to refuse a new withdrawal while one waits, and to see when one has left the queue.
//!
//! The account (`phoenix-rise-accounts` 0.15.0, `withdraw_queue.rs`; the tests check every
//! offset against its views):
//! - a header of 120 bytes: the discriminant at 0, then a sequence number, the budget, the
//!   total queued, the immediate withdrawal's fee at 64 and the enqueueing fee at 72;
//! - the deque's head and tail, node indices as `u32` at 120 and 124;
//! - the node allocator: the number of requests in the queue, a `u64` at 128;
//! - 2,048 nodes of 104 bytes from 144. A node's index counts from one, zero being none: node
//!   `i` is at `144 + 104 × (i − 1)`. A node holds the previous and the next node's index, as
//!   `u32` at 0 and 4, then the request: the trader account at 8, the amount in quote lots at
//!   72, and its state at 98.
//!
//! The queue is the deque: from its head, as many nodes as the allocator counts, each naming
//! the next. Nodes outside it are free, whatever they hold. The walk reads at most 2,048
//! nodes, Phoenix's capacity, and refuses a link outside the account rather than loop.

use core::ops::Range;

use phoenix_rise_ix::sha2_const;
use pinocchio::pubkey::Pubkey;

use super::error::PhoenixError;

/// Phoenix's discriminant of the withdraw queue, its first eight bytes.
pub const QUEUE_DISCRIMINANT: [u8; 8] = sha2_const(b"account:withdraw_queue").to_le_bytes();
/// How many requests the queue holds at most.
pub const QUEUE_CAPACITY: u32 = 2048;
/// The size of the account.
pub const QUEUE_LEN: usize = NODES_AT + NODE_LEN * QUEUE_CAPACITY as usize;

/// Where the header keeps the fee of an immediate withdrawal, in quote lots.
const WITHDRAWAL_FEE: Range<usize> = 64..72;
/// Where it keeps the fee the crank takes from the trader's collateral when it pays a queued
/// request, in quote lots.
const ENQUEUEING_FEE: Range<usize> = 72..80;
/// Where the deque keeps its head's node index.
const HEAD: Range<usize> = 120..124;
/// Where the allocator keeps the number of requests in the queue.
const SIZE: Range<usize> = 128..136;
/// Where the nodes start.
const NODES_AT: usize = 144;
/// The size of a node.
const NODE_LEN: usize = 104;
/// Where a node keeps the next node's index.
const NODE_NEXT: Range<usize> = 4..8;
/// Where a node's request keeps its trader account.
const NODE_TRADER: Range<usize> = 8..40;
/// Where it keeps its amount, in quote lots.
const NODE_AMOUNT: Range<usize> = 72..80;
/// Where it keeps its state.
const NODE_STATE: usize = 98;

/// The state of a request Phoenix has finished with: paid (`Processed`), `Rejected`,
/// `Dropped` or `Canceled`. Every other state is active, a state this program does not know
/// included: until Phoenix's code says otherwise, a request it still holds may yet be paid.
const TERMINAL_STATES: Range<u8> = 4..8;

/// The trader's active requests in the queue, and the fees Phoenix charges.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Queued {
    /// How many of the trader's requests are active: Phoenix allows one.
    pub requests: u32,
    /// What they ask for together, in quote lots: base units of USDC.
    pub amount: u64,
    /// What the crank will take from the trader's collateral for them on top, in quote
    /// lots: the queue's enqueueing fee for each.
    pub fees: u64,
}

impl Queued {
    /// Whether the trader has an active request.
    #[must_use]
    pub const fn any(&self) -> bool {
        self.requests > 0
    }

    /// What leaves the trader's collateral when the crank pays them: the amount and the
    /// fees, in quote lots.
    ///
    /// # Errors
    /// [`PhoenixError::ValueOutOfRange`] if the sum does not fit a `u64`.
    pub fn total(&self) -> Result<u64, PhoenixError> {
        self.amount
            .checked_add(self.fees)
            .ok_or(PhoenixError::ValueOutOfRange)
    }
}

/// The withdraw queue's data, checked for its size and discriminant.
#[derive(Clone, Copy, Debug)]
pub struct Queue<'a> {
    data: &'a [u8],
}

impl<'a> Queue<'a> {
    /// Reads the withdraw queue from its data.
    ///
    /// # Errors
    /// [`PhoenixError::UnreadableWithdrawQueue`] unless the data is the queue's size and
    /// starts with its discriminant.
    pub fn new(data: &'a [u8]) -> Result<Self, PhoenixError> {
        if data.len() != QUEUE_LEN || data.get(..8) != Some(&QUEUE_DISCRIMINANT[..]) {
            return Err(PhoenixError::UnreadableWithdrawQueue);
        }
        Ok(Self { data })
    }

    /// The fee of an immediate withdrawal, in quote lots.
    ///
    /// # Errors
    /// [`PhoenixError::UnreadableWithdrawQueue`] never, for data [`Self::new`] accepted.
    pub fn withdrawal_fee(&self) -> Result<u64, PhoenixError> {
        u64_at(self.data, WITHDRAWAL_FEE)
    }

    /// The fee the crank takes from the trader's collateral when it pays a queued request, in
    /// quote lots.
    ///
    /// # Errors
    /// [`PhoenixError::UnreadableWithdrawQueue`] never, for data [`Self::new`] accepted.
    pub fn enqueueing_fee(&self) -> Result<u64, PhoenixError> {
        u64_at(self.data, ENQUEUEING_FEE)
    }

    /// The active requests of the trader account `trader`, found by walking the queue.
    ///
    /// # Errors
    /// - [`PhoenixError::UnreadableWithdrawQueue`] if the queue counts more requests than it
    ///   holds, or a link names no node;
    /// - [`PhoenixError::ValueOutOfRange`] if the amounts or fees do not fit a `u64`.
    pub fn queued(&self, trader: &Pubkey) -> Result<Queued, PhoenixError> {
        let size = u64_at(self.data, SIZE)?;
        if size > u64::from(QUEUE_CAPACITY) {
            return Err(PhoenixError::UnreadableWithdrawQueue);
        }
        let fee = self.enqueueing_fee()?;
        let mut queued = Queued::default();
        let mut index = u32_at(self.data, HEAD)?;
        for _ in 0..size {
            let node = self.node(index)?;
            if node.get(NODE_TRADER) == Some(&trader[..]) && is_active(node)? {
                queued.requests = queued
                    .requests
                    .checked_add(1)
                    .ok_or(PhoenixError::ValueOutOfRange)?;
                queued.amount = queued
                    .amount
                    .checked_add(u64_at(node, NODE_AMOUNT)?)
                    .ok_or(PhoenixError::ValueOutOfRange)?;
                queued.fees = queued
                    .fees
                    .checked_add(fee)
                    .ok_or(PhoenixError::ValueOutOfRange)?;
            }
            index = u32_at(node, NODE_NEXT)?;
        }
        Ok(queued)
    }

    /// The node at `index`, counted from one.
    fn node(&self, index: u32) -> Result<&'a [u8], PhoenixError> {
        let offset = index
            .checked_sub(1)
            .filter(|offset| *offset < QUEUE_CAPACITY)
            .and_then(|offset| usize::try_from(offset).ok())
            .and_then(|offset| offset.checked_mul(NODE_LEN))
            .and_then(|offset| offset.checked_add(NODES_AT))
            .ok_or(PhoenixError::UnreadableWithdrawQueue)?;
        let end = offset
            .checked_add(NODE_LEN)
            .ok_or(PhoenixError::UnreadableWithdrawQueue)?;
        self.data
            .get(offset..end)
            .ok_or(PhoenixError::UnreadableWithdrawQueue)
    }
}

/// Whether the request a node holds is active: in a state Phoenix has not finished with.
fn is_active(node: &[u8]) -> Result<bool, PhoenixError> {
    let state = node
        .get(NODE_STATE)
        .ok_or(PhoenixError::UnreadableWithdrawQueue)?;
    Ok(!TERMINAL_STATES.contains(state))
}

fn u64_at(data: &[u8], at: Range<usize>) -> Result<u64, PhoenixError> {
    data.get(at)
        .and_then(|bytes| <[u8; 8]>::try_from(bytes).ok())
        .map(u64::from_le_bytes)
        .ok_or(PhoenixError::UnreadableWithdrawQueue)
}

fn u32_at(data: &[u8], at: Range<usize>) -> Result<u32, PhoenixError> {
    data.get(at)
        .and_then(|bytes| <[u8; 4]>::try_from(bytes).ok())
        .map(u32::from_le_bytes)
        .ok_or(PhoenixError::UnreadableWithdrawQueue)
}

#[cfg(test)]
pub(crate) mod test_queue {
    //! Withdraw queues as Phoenix writes them, for the tests here and the instructions'.

    use super::{HEAD, NODE_AMOUNT, NODE_LEN, NODE_NEXT, NODE_STATE, NODE_TRADER, NODES_AT};
    use super::{QUEUE_DISCRIMINANT, QUEUE_LEN, SIZE};

    /// Where a node keeps the previous node's index.
    const NODE_PREV: core::ops::Range<usize> = 0..4;
    /// Where the deque keeps its tail's node index.
    const TAIL: core::ops::Range<usize> = 124..128;
    /// Where the header keeps the enqueueing fee.
    const ENQUEUEING_FEE: core::ops::Range<usize> = 72..80;
    /// Where it keeps the immediate withdrawal's fee.
    const WITHDRAWAL_FEE: core::ops::Range<usize> = 64..72;

    /// A request: its trader account, its amount in quote lots, its state.
    #[derive(Clone, Copy, Debug)]
    pub(crate) struct Request {
        pub(crate) trader: [u8; 32],
        pub(crate) amount: u64,
        pub(crate) state: u8,
    }

    /// An empty queue with Phoenix's fees of today: 0.50 USDC each.
    pub(crate) fn empty() -> Vec<u8> {
        let mut data = vec![0; QUEUE_LEN];
        data[..8].copy_from_slice(&QUEUE_DISCRIMINANT);
        data[WITHDRAWAL_FEE].copy_from_slice(&500_000_u64.to_le_bytes());
        data[ENQUEUEING_FEE].copy_from_slice(&500_000_u64.to_le_bytes());
        data
    }

    /// A queue holding `requests` in order, in the nodes `nodes` names (counted from one),
    /// linked from head to tail as Phoenix links them.
    pub(crate) fn with(requests: &[Request], nodes: &[u32]) -> Vec<u8> {
        assert_eq!(requests.len(), nodes.len());
        let mut data = empty();
        for (place, (request, &index)) in requests.iter().zip(nodes).enumerate() {
            let at = node_at(index);
            let node = &mut data[at..at.strict_add(NODE_LEN)];
            let prev = place.checked_sub(1).map_or(0, |before| nodes[before]);
            let next = nodes.get(place.strict_add(1)).copied().unwrap_or(0);
            node[NODE_PREV].copy_from_slice(&prev.to_le_bytes());
            node[NODE_NEXT].copy_from_slice(&next.to_le_bytes());
            node[NODE_TRADER].copy_from_slice(&request.trader);
            node[NODE_AMOUNT].copy_from_slice(&request.amount.to_le_bytes());
            node[NODE_STATE] = request.state;
        }
        let head = nodes.first().copied().unwrap_or(0);
        let tail = nodes.last().copied().unwrap_or(0);
        data[HEAD].copy_from_slice(&head.to_le_bytes());
        data[TAIL].copy_from_slice(&tail.to_le_bytes());
        data[SIZE].copy_from_slice(&(requests.len() as u64).to_le_bytes());
        data
    }

    /// Where node `index`, counted from one, starts.
    pub(crate) fn node_at(index: u32) -> usize {
        let offset = usize::try_from(index.strict_sub(1)).unwrap();
        NODES_AT.strict_add(NODE_LEN.strict_mul(offset))
    }

    /// Sets the enqueueing fee.
    pub(crate) fn set_enqueueing_fee(data: &mut [u8], fee: u64) {
        data[ENQUEUEING_FEE].copy_from_slice(&fee.to_le_bytes());
    }

    /// Sets the number of requests the allocator counts, whatever the nodes hold.
    pub(crate) fn set_size(data: &mut [u8], size: u64) {
        data[SIZE].copy_from_slice(&size.to_le_bytes());
    }

    /// Sets the head's node index.
    pub(crate) fn set_head(data: &mut [u8], head: u32) {
        data[HEAD].copy_from_slice(&head.to_le_bytes());
    }
}

#[cfg(test)]
mod tests {
    use phoenix_rise_accounts::discriminants::PhoenixAccount;
    use phoenix_rise_accounts::withdraw_queue::{
        WITHDRAW_QUEUE_MAX_SIZE, WithdrawQueue, WithdrawQueueHeader, WithdrawRequestState,
    };
    use proptest::prelude::*;

    use super::test_queue::{self, Request};
    use super::*;

    const OURS: [u8; 32] = [7; 32];
    const THEIRS: [u8; 32] = [9; 32];

    const QUEUED: u8 = WithdrawRequestState::Queued as u8;

    fn request(trader: [u8; 32], amount: u64, state: WithdrawRequestState) -> Request {
        Request {
            trader,
            amount,
            state: state as u8,
        }
    }

    /// The trader's active requests, as Phoenix's own views read them.
    fn phoenix_reads(data: &[u8], trader: &[u8; 32]) -> (u32, u64) {
        let queue = WithdrawQueue::try_from_account_bytes(data).expect("Phoenix reads the queue");
        let mut found = (0_u32, 0_u64);
        for entry in queue.iter() {
            let request = entry.expect("Phoenix walks the queue").request;
            if request.trader_key() == *trader && request.is_active() {
                found.0 = found.0.strict_add(1);
                found.1 = found.1.strict_add(request.amount().as_inner());
            }
        }
        found
    }

    #[test]
    fn the_layout_is_phoenixs() {
        assert_eq!(
            QUEUE_DISCRIMINANT,
            PhoenixAccount::WithdrawQueueHeader.discriminant()
        );
        assert_eq!(QUEUE_CAPACITY as usize, WITHDRAW_QUEUE_MAX_SIZE);
        assert_eq!(QUEUE_LEN, 213_136);
        let mut data = test_queue::with(
            &[
                request(THEIRS, 11, WithdrawRequestState::Queued),
                request(OURS, 22, WithdrawRequestState::Waiting),
            ],
            &[5, 2],
        );
        test_queue::set_enqueueing_fee(&mut data, 333);
        let header = WithdrawQueueHeader::try_from_account_bytes(&data).expect("a header");
        assert_eq!(header.enqueueing_fee().as_inner(), 333);
        assert_eq!(header.withdrawal_fee().as_inner(), 500_000);
        let queue = WithdrawQueue::try_from_account_bytes(&data).expect("a queue");
        assert_eq!(queue.len(), 2);
        assert_eq!(queue.head_node_index(), Some(5));
        assert_eq!(queue.tail_node_index(), Some(2));
        let entries: Vec<_> = queue.iter().map(|entry| entry.expect("an entry")).collect();
        assert_eq!(entries[0].node_index, 5);
        assert_eq!(entries[0].request.trader_key(), THEIRS);
        assert_eq!(entries[0].request.amount().as_inner(), 11);
        assert_eq!(
            entries[0].request.state(),
            Some(WithdrawRequestState::Queued)
        );
        assert_eq!(entries[1].node_index, 2);
        assert_eq!(entries[1].request.trader_key(), OURS);
        assert_eq!(entries[1].request.amount().as_inner(), 22);
        assert_eq!(
            entries[1].request.state(),
            Some(WithdrawRequestState::Waiting)
        );
        let ours = Queue::new(&data).expect("ours too");
        assert_eq!(ours.enqueueing_fee(), Ok(333));
        assert_eq!(ours.withdrawal_fee(), Ok(500_000));
    }

    #[test]
    fn the_terminal_states_are_phoenixs() {
        for raw in 0..=u8::MAX {
            let ours = !TERMINAL_STATES.contains(&raw);
            match WithdrawRequestState::from_u8(raw) {
                Some(state) => assert_eq!(ours, state.is_active(), "{state:?}"),
                // A state Phoenix does not name yet: counted as active.
                None => assert!(ours, "{raw}"),
            }
        }
    }

    #[test]
    fn an_empty_queue_has_nothing_of_the_trader() {
        let data = test_queue::empty();
        let queued = Queue::new(&data).expect("a queue").queued(&OURS);
        assert_eq!(queued, Ok(Queued::default()));
        assert!(!Queued::default().any());
    }

    #[test]
    fn the_traders_request_is_found_among_others() {
        let data = test_queue::with(
            &[
                request(THEIRS, 1_000, WithdrawRequestState::Queued),
                request(OURS, 25_000_000, WithdrawRequestState::Queued),
                request(THEIRS, 3_000, WithdrawRequestState::Pending),
            ],
            &[1, 2048, 7],
        );
        let queued = Queue::new(&data).expect("a queue").queued(&OURS);
        assert_eq!(
            queued,
            Ok(Queued {
                requests: 1,
                amount: 25_000_000,
                fees: 500_000,
            })
        );
        assert_eq!(queued.and_then(|queued| queued.total()), Ok(25_500_000));
        assert_eq!(phoenix_reads(&data, &OURS), (1, 25_000_000));
    }

    #[test]
    fn a_finished_request_is_not_queued() {
        for state in [
            WithdrawRequestState::Processed,
            WithdrawRequestState::Rejected,
            WithdrawRequestState::Dropped,
            WithdrawRequestState::Canceled,
        ] {
            let data = test_queue::with(&[request(OURS, 5, state)], &[3]);
            let queued = Queue::new(&data).expect("a queue").queued(&OURS);
            assert_eq!(queued, Ok(Queued::default()), "{state:?}");
            assert_eq!(phoenix_reads(&data, &OURS), (0, 0), "{state:?}");
        }
    }

    #[test]
    fn every_active_state_is_queued() {
        for state in [
            WithdrawRequestState::Pending,
            WithdrawRequestState::Queued,
            WithdrawRequestState::Processing,
            WithdrawRequestState::Waiting,
        ] {
            let data = test_queue::with(&[request(OURS, 5, state)], &[3]);
            let queued = Queue::new(&data).expect("a queue").queued(&OURS);
            assert_eq!(queued.map(|queued| queued.requests), Ok(1), "{state:?}");
        }
    }

    #[test]
    fn a_node_outside_the_queue_is_free_whatever_it_holds() {
        // Node 4 still holds the trader's old request, but the queue is only node 9.
        let mut data = test_queue::with(&[request(THEIRS, 1, WithdrawRequestState::Queued)], &[9]);
        let stale = test_queue::with(&[request(OURS, 50, WithdrawRequestState::Queued)], &[4]);
        let at = test_queue::node_at(4);
        let node = at..at.strict_add(NODE_LEN);
        data[node.clone()].copy_from_slice(&stale[node]);
        let queued = Queue::new(&data).expect("a queue").queued(&OURS);
        assert_eq!(queued, Ok(Queued::default()));
        assert_eq!(phoenix_reads(&data, &OURS), (0, 0));
    }

    #[test]
    fn two_requests_of_the_trader_count_together() {
        // Phoenix replaces a trader's request, so this should not happen; if it does, both
        // count, and both block a new withdrawal.
        let data = test_queue::with(
            &[
                request(OURS, 10, WithdrawRequestState::Queued),
                request(OURS, 20, WithdrawRequestState::Queued),
            ],
            &[1, 2],
        );
        let queued = Queue::new(&data).expect("a queue").queued(&OURS);
        assert_eq!(
            queued,
            Ok(Queued {
                requests: 2,
                amount: 30,
                fees: 1_000_000,
            })
        );
    }

    #[test]
    fn a_queue_of_another_size_or_discriminant_is_refused() {
        let data = test_queue::empty();
        assert_eq!(
            Queue::new(&data[..QUEUE_LEN.strict_sub(1)]).map(|_| ()),
            Err(PhoenixError::UnreadableWithdrawQueue)
        );
        let mut longer = data.clone();
        longer.push(0);
        assert_eq!(
            Queue::new(&longer).map(|_| ()),
            Err(PhoenixError::UnreadableWithdrawQueue)
        );
        let mut other = data;
        other[0] ^= 1;
        assert_eq!(
            Queue::new(&other).map(|_| ()),
            Err(PhoenixError::UnreadableWithdrawQueue)
        );
    }

    #[test]
    fn a_queue_counting_more_than_it_holds_is_refused() {
        let mut data = test_queue::empty();
        test_queue::set_size(&mut data, u64::from(QUEUE_CAPACITY).strict_add(1));
        let queued = Queue::new(&data).expect("a queue").queued(&OURS);
        assert_eq!(queued, Err(PhoenixError::UnreadableWithdrawQueue));
    }

    #[test]
    fn a_link_outside_the_nodes_is_refused() {
        for head in [0, QUEUE_CAPACITY.strict_add(1), u32::MAX] {
            let mut data =
                test_queue::with(&[request(OURS, 1, WithdrawRequestState::Queued)], &[1]);
            test_queue::set_head(&mut data, head);
            let queued = Queue::new(&data).expect("a queue").queued(&OURS);
            assert_eq!(queued, Err(PhoenixError::UnreadableWithdrawQueue), "{head}");
        }
        // The last node names none, but the queue counts one more.
        let mut data = test_queue::with(&[request(OURS, 1, WithdrawRequestState::Queued)], &[1]);
        test_queue::set_size(&mut data, 2);
        let queued = Queue::new(&data).expect("a queue").queued(&OURS);
        assert_eq!(queued, Err(PhoenixError::UnreadableWithdrawQueue));
    }

    #[test]
    fn a_cycle_ends_after_the_count() {
        // Two nodes naming each other: the walk reads as many as the queue counts.
        let mut data = test_queue::with(
            &[
                request(OURS, 1, WithdrawRequestState::Queued),
                request(THEIRS, 2, WithdrawRequestState::Queued),
            ],
            &[1, 2],
        );
        let second = test_queue::node_at(2);
        let next = second.strict_add(NODE_NEXT.start)..second.strict_add(NODE_NEXT.end);
        data[next].copy_from_slice(&1_u32.to_le_bytes());
        test_queue::set_size(&mut data, 5);
        let queued = Queue::new(&data).expect("a queue").queued(&OURS);
        // Nodes 1, 2, 1, 2, 1: the trader's request three times.
        assert_eq!(queued.map(|queued| queued.requests), Ok(3));
    }

    #[test]
    fn amounts_that_overflow_are_refused() {
        let data = test_queue::with(
            &[
                request(OURS, u64::MAX, WithdrawRequestState::Queued),
                request(OURS, 1, WithdrawRequestState::Queued),
            ],
            &[1, 2],
        );
        let queued = Queue::new(&data).expect("a queue").queued(&OURS);
        assert_eq!(queued, Err(PhoenixError::ValueOutOfRange));
        let mut data = test_queue::with(&[request(OURS, 1, WithdrawRequestState::Queued)], &[1]);
        test_queue::set_enqueueing_fee(&mut data, u64::MAX);
        let queued = Queue::new(&data).expect("a queue").queued(&OURS);
        assert_eq!(
            queued.map(|queued| queued.fees),
            Ok(u64::MAX),
            "one fee fits"
        );
        assert_eq!(
            queued.and_then(|queued| queued.total()),
            Err(PhoenixError::ValueOutOfRange)
        );
    }

    #[test]
    fn a_full_queue_is_walked_to_its_end() {
        let requests: Vec<Request> = (0..QUEUE_CAPACITY)
            .map(|index| Request {
                trader: if index.strict_add(1) == QUEUE_CAPACITY {
                    OURS
                } else {
                    THEIRS
                },
                amount: u64::from(index).strict_add(1),
                state: QUEUED,
            })
            .collect();
        let nodes: Vec<u32> = (1..=QUEUE_CAPACITY).rev().collect();
        let data = test_queue::with(&requests, &nodes);
        let queued = Queue::new(&data).expect("a queue").queued(&OURS);
        assert_eq!(
            queued.map(|queued| (queued.requests, queued.amount)),
            Ok((1, u64::from(QUEUE_CAPACITY)))
        );
        assert_eq!(phoenix_reads(&data, &OURS), (1, u64::from(QUEUE_CAPACITY)));
    }

    proptest! {
        /// Whatever the queue holds, the walk finds what Phoenix's own views find.
        ///
        /// Threat: T-42.
        #[test]
        fn the_walk_finds_what_phoenix_finds(
            entries in prop::collection::vec(
                (any::<bool>(), 0_u64..1_000_000_000, 0_u8..10),
                0..40,
            ),
            start in 1_u32..2000,
        ) {
            let requests: Vec<Request> = entries
                .iter()
                .map(|&(ours, amount, state)| Request {
                    trader: if ours { OURS } else { THEIRS },
                    amount,
                    state,
                })
                .collect();
            let nodes: Vec<u32> = (0..requests.len())
                .map(|place| {
                    let place = u32::try_from(place).expect("small");
                    start.strict_add(place.strict_mul(7) % 41)
                })
                .collect();
            let mut unique = nodes.clone();
            unique.sort_unstable();
            unique.dedup();
            prop_assume!(unique.len() == nodes.len());
            let data = test_queue::with(&requests, &nodes);
            let queued = Queue::new(&data).expect("a queue").queued(&OURS).expect("a walk");
            // Phoenix's views count a state they do not name as inactive; the program counts
            // it as active, so those are added to what Phoenix finds.
            let unknown_ours = requests
                .iter()
                .filter(|request| {
                    request.trader == OURS && WithdrawRequestState::from_u8(request.state).is_none()
                })
                .fold((0_u32, 0_u64), |(count, sum), request| {
                    (count.strict_add(1), sum.strict_add(request.amount))
                });
            let (count, amount) = phoenix_reads(&data, &OURS);
            prop_assert_eq!(queued.requests, count.strict_add(unknown_ours.0));
            prop_assert_eq!(queued.amount, amount.strict_add(unknown_ours.1));
            prop_assert_eq!(queued.fees, u64::from(queued.requests).strict_mul(500_000));
        }
    }
}
