//! Independent replays on all CPUs.

use std::num::NonZero;
use std::sync::atomic::{AtomicUsize, Ordering};

use crate::Error;

/// `f` of every item, on all CPUs, in the order of `items`. Replays differ in length, so
/// each worker takes the next item when it is free.
///
/// # Errors
/// An error of `f`; [`Error::Panic`] if a worker thread panicked.
pub(crate) fn map<T: Sync, R: Send>(
    items: &[T],
    f: impl Fn(&T) -> Result<R, Error> + Sync,
) -> Result<Vec<R>, Error> {
    let threads = std::thread::available_parallelism()
        .map_or(1, NonZero::get)
        .min(items.len().max(1));
    let next = AtomicUsize::new(0);
    std::thread::scope(|scope| {
        let workers: Vec<_> = (0..threads)
            .map(|_| {
                scope.spawn(|| {
                    let mut done = Vec::new();
                    loop {
                        let index = next.fetch_add(1, Ordering::Relaxed);
                        let Some(item) = items.get(index) else {
                            return Ok::<_, Error>(done);
                        };
                        done.push((index, f(item)?));
                    }
                })
            })
            .collect();
        let mut all = Vec::with_capacity(items.len());
        for worker in workers {
            all.extend(worker.join().map_err(|_| Error::Panic)??);
        }
        all.sort_unstable_by_key(|&(index, _)| index);
        Ok(all.into_iter().map(|(_, result)| result).collect())
    })
}

#[cfg(test)]
#[allow(clippy::arithmetic_side_effects)]
mod tests {
    use super::*;

    #[test]
    fn results_keep_the_order_of_the_items() {
        let items: Vec<u64> = (0..1_000).collect();
        let squares = map(&items, |&n| Ok(n * n)).unwrap();
        assert_eq!(squares, items.iter().map(|n| n * n).collect::<Vec<_>>());
        assert_eq!(map(&[] as &[u64], |&n| Ok(n)).unwrap(), Vec::<u64>::new());
    }

    #[test]
    fn an_error_stops_the_map() {
        let items: Vec<u64> = (0..100).collect();
        let result = map(
            &items,
            |&n| if n == 42 { Err(Error::Overflow) } else { Ok(n) },
        );
        assert!(matches!(result, Err(Error::Overflow)));
    }
}
