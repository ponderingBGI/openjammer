//! Putting things in order, and gathering them, with little code.
//!
//! The standard library's sort is compiled anew for each type it is used on,
//! and collecting into a map or a set sorts a copy first. In the engine a page
//! has to load, those copies were an eighth of all the code. Here one sort
//! serves every type. It asks for memory, so nothing sorts with it in a block.

use alloc::vec::Vec;
use core::cmp::Ordering;

/// Put `items` in order; those that are equal stay as they were.
pub fn sort_by<T>(items: &mut [T], mut order: impl FnMut(&T, &T) -> Ordering) {
    let mut from: Vec<usize> = (0..items.len()).collect();
    arrange(&mut from, &mut |a, b| order(&items[a], &items[b]));
    // `from` says whose item each place takes. One that is taken away leaves
    // its place to the next, until the first one's own is reached.
    for first in 0..from.len() {
        let mut place = first;
        loop {
            let next = core::mem::replace(&mut from[place], place);
            if next == first {
                break;
            }
            items.swap(place, next);
            place = next;
        }
    }
}

/// [`sort_by`] what `key` gives for each.
pub fn sort_by_key<T, K: Ord>(items: &mut [T], mut key: impl FnMut(&T) -> K) {
    sort_by(items, |a, b| key(a).cmp(&key(b)));
}

/// The one sort there is: of numbers that stand for the items.
fn arrange(places: &mut [usize], order: &mut dyn FnMut(usize, usize) -> Ordering) {
    places.sort_by(|&a, &b| order(a, b));
}

/// `items` in a map or a set, put in one by one. Of two with one key the last stays.
pub fn gathered<C: Default + Extend<T>, T>(items: impl IntoIterator<Item = T>) -> C {
    let mut all = C::default();
    all.extend(items);
    all
}

#[cfg(test)]
mod tests {
    use super::*;
    use alloc::collections::BTreeMap;
    use alloc::string::{String, ToString};

    #[test]
    fn it_orders_as_the_standard_sort_does_and_keeps_equals_in_place() {
        // Every length up to 60, with many equals, from a small generator.
        let mut seed = 7u32;
        for length in 0..60 {
            let items: Vec<(u32, String)> = (0..length)
                .map(|at: u32| {
                    seed = seed.wrapping_mul(1_103_515_245).wrapping_add(12_345);
                    ((seed >> 16) % 9, at.to_string())
                })
                .collect();
            let mut ours = items.clone();
            let mut theirs = items;
            sort_by_key(&mut ours, |item| item.0);
            theirs.sort_by_key(|item| item.0);
            assert_eq!(ours, theirs);
        }
    }

    #[test]
    fn of_two_with_one_key_the_last_stays() {
        let map: BTreeMap<&str, u32> = gathered([("a", 1), ("b", 2), ("a", 3)]);
        assert_eq!(map, BTreeMap::from([("a", 3), ("b", 2)]));
    }
}
