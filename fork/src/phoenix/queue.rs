//! Phoenix's withdraw queue crowded with other traders' requests, as a run on Phoenix leaves
//! it (threat model T-42, T-60). The program walks the queue for its trader's request in every
//! remedy (`programs/ballast/src/venues/phoenix/queue.rs`), so what a remedy costs grows with
//! the queue, which holds at most 2,048 requests.
//!
//! The queue (`phoenix-rise-accounts` 0.15.0, `withdraw_queue.rs`): a header of 120 bytes,
//! whose total queued is a `u64` at 56; the deque's head and tail, node indices as `u32` at
//! 120 and 124; the node allocator's count of requests, a `u64` at 128, then its bump index
//! and the head of its free list, `u32` at 136 and 140; then 2,048 nodes of 104 bytes from
//! 144, counted from one, zero being none. A node holds the previous and the next node's
//! index, then the request: the trader account and its wallet, the amount, the slot it was
//! asked at and the slot it last changed, how many times it changed, its state and why.
//!
//! The allocator hands out the head of its free list, or a fresh node at the bump index while
//! the list is empty, the head and the bump index being equal: on the snapshot the queue is
//! empty, node 1 is free and names node 2, the bump index.

use std::mem::size_of;

use phoenix_rise_accounts::withdraw_queue::{
    WITHDRAW_QUEUE_MAX_SIZE, WithdrawQueue, WithdrawQueueNode, WithdrawRequestState,
    WithdrawTransitionReason,
};

use super::{Phoenix, layout, trading::WITHDRAW_QUEUE, write_u64};
use crate::{Address, ForkError};

/// Where the header keeps what the queue holds in all, in quote lots.
const TOTAL_QUEUED_AT: usize = 56;
/// Where the deque keeps its head's and its tail's node index.
const HEAD_AT: usize = 120;
const TAIL_AT: usize = 124;
/// Where the allocator keeps the number of requests, its bump index and its free list's head.
const SIZE_AT: usize = 128;
const BUMP_AT: usize = 136;
const FREE_AT: usize = 140;
/// Where the nodes start, and a node's size.
const NODES_AT: usize = 144;
const NODE_LEN: usize = size_of::<WithdrawQueueNode>();

/// Where a node keeps the previous and the next node's index.
const PREV_AT: usize = 0;
const NEXT_AT: usize = 4;
/// Where its request keeps the trader account, the wallet, the amount, the slots, the count of
/// changes, the state and the reason.
const TRADER_AT: usize = 8;
const WALLET_AT: usize = 40;
const AMOUNT_AT: usize = 72;
const SUBMITTED_AT: usize = 80;
const UPDATED_AT: usize = 88;
const TRANSITIONS_AT: usize = 96;
const STATE_AT: usize = 98;
const REASON_AT: usize = 99;

/// The first byte of a crowd's trader accounts, and of their wallets: addresses no program
/// derives, followed by the request's place.
const CROWD_TRADER: u8 = 0xC0;
const CROWD_WALLET: u8 = 0xC1;

impl Phoenix<'_> {
    /// Fills Phoenix's empty withdraw queue with `count` requests of `amount` quote lots
    /// each, queued now, in order, by traders with no account on the fork: the crowd a run on
    /// Phoenix leaves ahead of a request. The first waits for the budget, the others for the
    /// ones before them, as Phoenix records them.
    ///
    /// # Errors
    ///
    /// [`ForkError::Layout`] if the queue is not what Phoenix's views read, or holds requests
    /// already; [`ForkError::OutOfRange`] if `count` exceeds its capacity or the requests'
    /// total does not fit a `u64`. Either way, nothing changes.
    pub fn crowd_withdraw_queue(&mut self, count: u32, amount: u64) -> Result<(), ForkError> {
        let (address, mut account) = self.withdraw_queue()?;
        let slot = self.fork.clock().slot;
        crowd(&mut account.data, count, amount, slot)?;
        self.fork.set_account(address, account)
    }

    /// How many requests Phoenix's withdraw queue holds, and where the trader account
    /// `trader`'s active request is among them, counted from the head, if it has one.
    ///
    /// # Errors
    ///
    /// [`ForkError::Layout`] if the queue is not what Phoenix's views read.
    pub fn withdraw_queue_place(
        &self,
        trader: &Address,
    ) -> Result<(usize, Option<usize>), ForkError> {
        let (_, account) = self.withdraw_queue()?;
        let queue = decode(&account.data)?;
        let mut place = None;
        for (index, entry) in queue.iter().enumerate() {
            let request = entry
                .map_err(|error| layout(WITHDRAW_QUEUE, error))?
                .request;
            if request.trader_key() == trader.to_bytes() && request.is_active() {
                place = Some(index);
            }
        }
        Ok((queue.len(), place))
    }
}

/// The trader account of the crowd's `index`th request, counted from one.
fn crowd_trader(index: u32) -> Address {
    crowd_address(CROWD_TRADER, index)
}

fn crowd_address(first: u8, index: u32) -> Address {
    let mut bytes = [first; 32];
    let [.., a, b, c, d] = &mut bytes;
    [*a, *b, *c, *d] = index.to_le_bytes();
    Address::new_from_array(bytes)
}

/// Writes [`Phoenix::crowd_withdraw_queue`]'s requests into the queue's data, and reads them
/// back through Phoenix's views. `slot` is now.
fn crowd(data: &mut [u8], count: u32, amount: u64, slot: u64) -> Result<(), ForkError> {
    let capacity = u32::try_from(WITHDRAW_QUEUE_MAX_SIZE).unwrap_or(u32::MAX);
    if count > capacity {
        return Err(ForkError::OutOfRange(format!(
            "{count} requests, above the queue's capacity of {capacity}"
        )));
    }
    let total = u64::from(count).checked_mul(amount).ok_or_else(|| {
        ForkError::OutOfRange(format!("{count} requests of {amount} do not fit a u64"))
    })?;
    if !decode(data)?.is_empty() {
        return Err(layout(WITHDRAW_QUEUE, "the queue holds requests already"));
    }
    if count == 0 {
        return Ok(());
    }

    // `count` is at most 2,048, so neither end of the deque nor the bump index overflows.
    let next_free = count.saturating_add(1);
    write_u64(data, TOTAL_QUEUED_AT, total, WITHDRAW_QUEUE)?;
    write_u32(data, HEAD_AT, 1)?;
    write_u32(data, TAIL_AT, count)?;
    write_u64(data, SIZE_AT, u64::from(count), WITHDRAW_QUEUE)?;
    write_u32(data, BUMP_AT, next_free)?;
    write_u32(data, FREE_AT, next_free)?;
    for index in 1..=count {
        let reason = if index == 1 {
            WithdrawTransitionReason::InsufficientBudget
        } else {
            WithdrawTransitionReason::QueueOrdering
        };
        let next = if index == count {
            0
        } else {
            index.saturating_add(1)
        };
        let node = node(data, index)?;
        node.fill(0);
        write_u32(node, PREV_AT, index.saturating_sub(1))?;
        write_u32(node, NEXT_AT, next)?;
        write(node, TRADER_AT, &crowd_trader(index).to_bytes())?;
        write(
            node,
            WALLET_AT,
            &crowd_address(CROWD_WALLET, index).to_bytes(),
        )?;
        write_u64(node, AMOUNT_AT, amount, WITHDRAW_QUEUE)?;
        write_u64(node, SUBMITTED_AT, slot, WITHDRAW_QUEUE)?;
        write_u64(node, UPDATED_AT, slot, WITHDRAW_QUEUE)?;
        write(node, TRANSITIONS_AT, &1_u16.to_le_bytes())?;
        write(node, STATE_AT, &[WithdrawRequestState::Queued as u8])?;
        write(node, REASON_AT, &[reason as u8])?;
    }

    check(data, count, amount, total)
}

/// Reads the crowd back through Phoenix's views: `count` requests, at least one, of `amount`,
/// in order from the head, each queued, `total` in all, and the allocator next handing out a
/// fresh node.
fn check(data: &[u8], count: u32, amount: u64, total: u64) -> Result<(), ForkError> {
    let queue = decode(data)?;
    if queue.len() != usize::try_from(count).unwrap_or(usize::MAX)
        || queue.head_node_index().zip(queue.tail_node_index()) != Some((1, count))
        || queue.bump_index() != count.saturating_add(1)
        || queue.free_list_head() != queue.bump_index()
        || queue.header().total_queued_amount().as_inner() != total
    {
        return Err(layout(
            WITHDRAW_QUEUE,
            "the deque or the allocator is not where it should be",
        ));
    }
    for (place, entry) in (1..).zip(queue.iter()) {
        let entry = entry.map_err(|error| layout(WITHDRAW_QUEUE, error))?;
        let request = entry.request;
        if entry.node_index != place
            || request.trader_key() != crowd_trader(place).to_bytes()
            || request.amount().as_inner() != amount
            || request.state() != Some(WithdrawRequestState::Queued)
        {
            return Err(layout(
                WITHDRAW_QUEUE,
                format!("request {place} is not where it should be"),
            ));
        }
    }
    Ok(())
}

fn decode(data: &[u8]) -> Result<WithdrawQueue<'_>, ForkError> {
    WithdrawQueue::try_from_account_bytes(data).map_err(|error| layout(WITHDRAW_QUEUE, error))
}

/// Node `index` of the queue's data, counted from one.
fn node(data: &mut [u8], index: u32) -> Result<&mut [u8], ForkError> {
    let at = usize::try_from(index)
        .ok()
        .and_then(|index| index.checked_sub(1))
        .and_then(|index| index.checked_mul(NODE_LEN))
        .and_then(|offset| offset.checked_add(NODES_AT));
    at.and_then(|at| Some(at..at.checked_add(NODE_LEN)?))
        .and_then(|range| data.get_mut(range))
        .ok_or_else(|| layout(WITHDRAW_QUEUE, format!("no node {index}")))
}

/// Writes `bytes` at `at` in `data`.
fn write(data: &mut [u8], at: usize, bytes: &[u8]) -> Result<(), ForkError> {
    at.checked_add(bytes.len())
        .and_then(|end| data.get_mut(at..end))
        .ok_or_else(|| {
            layout(
                WITHDRAW_QUEUE,
                format!("no {} bytes at byte {at}", bytes.len()),
            )
        })?
        .copy_from_slice(bytes);
    Ok(())
}

/// Writes `value` at `at` in `data`, little-endian, as Phoenix keeps its `u32`s.
fn write_u32(data: &mut [u8], at: usize, value: u32) -> Result<(), ForkError> {
    write(data, at, &value.to_le_bytes())
}

#[cfg(test)]
mod tests {
    use phoenix_rise_accounts::PhoenixAccount;

    use super::*;

    /// The size of the queue's account.
    const QUEUE_LEN: usize = NODES_AT + NODE_LEN * WITHDRAW_QUEUE_MAX_SIZE;

    /// An empty queue as the snapshot holds it: node 1 freed, and the free list naming the
    /// bump index after it.
    fn empty() -> Vec<u8> {
        let mut data = vec![0; QUEUE_LEN];
        data[..8].copy_from_slice(&PhoenixAccount::WithdrawQueueHeader.discriminant());
        write_u32(&mut data, BUMP_AT, 2).unwrap();
        write_u32(&mut data, FREE_AT, 1).unwrap();
        write_u32(&mut data, NODES_AT + PREV_AT, 2).unwrap();
        write_u32(&mut data, NODES_AT + NEXT_AT, u32::MAX).unwrap();
        data
    }

    #[test]
    fn the_offsets_are_the_views() {
        assert_eq!(NODE_LEN, 104);
        assert_eq!(QUEUE_LEN, 213_136);
        assert_eq!(REASON_AT + 1 + 4, NODE_LEN);
    }

    #[test]
    fn a_crowd_reads_back_in_order_through_phoenixs_views() {
        let mut data = empty();
        crowd(&mut data, 3, 1_000_000, 42).unwrap();
        let queue = decode(&data).unwrap();
        let requests: Vec<_> = queue.iter().map(|entry| entry.unwrap().request).collect();
        assert_eq!(requests.len(), 3);
        assert_eq!(requests[0].submission_slot(), 42);
        assert_eq!(
            requests[0].last_transition_reason(),
            Some(WithdrawTransitionReason::InsufficientBudget)
        );
        assert_eq!(
            requests[2].last_transition_reason(),
            Some(WithdrawTransitionReason::QueueOrdering)
        );
        assert_eq!(
            requests[2].wallet_key(),
            crowd_address(CROWD_WALLET, 3).to_bytes()
        );
        assert_eq!(queue.header().total_queued_amount().as_inner(), 3_000_000);
    }

    #[test]
    fn a_full_queue_leaves_the_allocator_nothing_to_hand_out() {
        let mut data = empty();
        let capacity = u32::try_from(WITHDRAW_QUEUE_MAX_SIZE).unwrap();
        crowd(&mut data, capacity, 1, 0).unwrap();
        let queue = decode(&data).unwrap();
        assert!(queue.is_full());
        assert_eq!(queue.bump_index(), capacity + 1);
    }

    #[test]
    fn a_crowd_refuses_a_queue_with_requests_or_more_than_it_holds() {
        let mut data = empty();
        crowd(&mut data, 1, 1, 0).unwrap();
        assert!(matches!(
            crowd(&mut data, 1, 1, 0),
            Err(ForkError::Layout { .. })
        ));

        let mut data = empty();
        let before = data.clone();
        let capacity = u32::try_from(WITHDRAW_QUEUE_MAX_SIZE).unwrap();
        assert!(matches!(
            crowd(&mut data, capacity + 1, 1, 0),
            Err(ForkError::OutOfRange(_))
        ));
        assert!(matches!(
            crowd(&mut data, 2, u64::MAX, 0),
            Err(ForkError::OutOfRange(_))
        ));
        assert_eq!(data, before);
    }

    #[test]
    fn an_empty_crowd_leaves_the_queue_as_it_was() {
        let mut data = empty();
        let before = data.clone();
        crowd(&mut data, 0, 1, 0).unwrap();
        assert_eq!(data, before);
    }
}
