//! One thing that two threads take turns with: what plays (`stage.rs`),
//! which the thread that makes the sound needs for every block and the
//! service needs for some of what it is asked.
//!
//! The service takes hold of it by touching it and lets go when it says so
//! ([`Hold::leave`]), so what never touches it, writing a file or telling a
//! client, never holds up the sound. While the sound waits for the service
//! to let go, the service is run at the sound's priority: on Linux the lock
//! is one that lends it ([`futex::lock_pi`]), elsewhere the system does what
//! it can. Whoever waits is next: letting go and taking hold again at once
//! does not pass by the other. The one exception is a thread that comes first
//! on Linux, which the kernel lets pass one that does not: so the thread that
//! makes the sound pauses now and then without holding it (`stage.rs`).

use std::cell::{Cell, OnceCell};
use std::ops::{Deref, DerefMut};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

struct Shared<T> {
    gate: Gate,
    /// Empty while someone holds it, who went through the gate.
    here: Mutex<Option<Box<T>>>,
}

/// One thread's end of a thing it takes turns with.
pub struct Hold<T> {
    shared: Arc<Shared<T>>,
    /// The thing, while this end holds it, and since when.
    held: OnceCell<(Box<T>, Instant)>,
    longest: Cell<Duration>,
}

impl<T> Hold<T> {
    /// The first end, which does not hold it yet.
    pub fn new(thing: T) -> Hold<T> {
        Hold {
            shared: Arc::new(Shared {
                gate: Gate::default(),
                here: Mutex::new(Some(Box::new(thing))),
            }),
            held: OnceCell::new(),
            longest: Cell::default(),
        }
    }

    /// Another end, for another thread.
    pub fn other(&self) -> Hold<T> {
        Hold {
            shared: self.shared.clone(),
            held: OnceCell::new(),
            longest: Cell::default(),
        }
    }

    /// Let the other end have it. Touching it takes hold of it again.
    pub fn leave(&mut self) {
        let Some((thing, since)) = self.held.take() else {
            return;
        };
        self.longest.set(self.longest.get().max(since.elapsed()));
        *self.shared.here.lock().unwrap_or_else(|e| e.into_inner()) = Some(thing);
        self.shared.gate.leave();
    }

    /// Count anew how long this end holds it.
    pub fn forget(&mut self) {
        self.leave();
        self.longest.set(Duration::ZERO);
    }

    /// The longest this end held it.
    pub fn longest(&self) -> Duration {
        let now = self.held.get().map(|(_, since)| since.elapsed());
        self.longest.get().max(now.unwrap_or_default())
    }

    fn enter(&self) -> (Box<T>, Instant) {
        self.shared.gate.enter();
        let here = &self.shared.here;
        let thing = here.lock().unwrap_or_else(|e| e.into_inner()).take();
        let thing = thing.expect("whoever went through the gate brought it back");
        (thing, Instant::now())
    }
}

impl<T> Deref for Hold<T> {
    type Target = T;
    fn deref(&self) -> &T {
        &self.held.get_or_init(|| self.enter()).0
    }
}

impl<T> DerefMut for Hold<T> {
    fn deref_mut(&mut self) -> &mut T {
        let _ = self.held.get_or_init(|| self.enter());
        let held = self.held.get_mut();
        &mut held.expect("taken hold of just now").0
    }
}

impl<T> Drop for Hold<T> {
    fn drop(&mut self) {
        self.leave();
    }
}

/// Lets one thread through at a time.
#[cfg(target_os = "linux")]
#[derive(Default)]
struct Gate(std::sync::atomic::AtomicU32);

#[cfg(target_os = "linux")]
impl Gate {
    fn enter(&self) {
        use rustix::{io::Errno, thread::futex};
        use std::sync::atomic::Ordering;
        // The word holds the number of the thread that is through, which is
        // how the kernel knows whom to lend the priority of one that waits.
        let me = rustix::thread::gettid().as_raw_nonzero().get() as u32;
        let free = (self.0).compare_exchange(0, me, Ordering::Acquire, Ordering::Relaxed);
        if free.is_ok() {
            return;
        }
        loop {
            match futex::lock_pi(&self.0, futex::Flags::PRIVATE, None) {
                Ok(()) => return,
                Err(Errno::INTR | Errno::AGAIN) => {}
                Err(e) => panic!("one thread went through the gate twice, or it broke: {e}"),
            }
        }
    }

    fn leave(&self) {
        use rustix::thread::futex;
        use std::sync::atomic::Ordering;
        let me = rustix::thread::gettid().as_raw_nonzero().get() as u32;
        let alone = (self.0).compare_exchange(me, 0, Ordering::Release, Ordering::Relaxed);
        if alone.is_err() {
            let _ = futex::unlock_pi(&self.0, futex::Flags::PRIVATE);
        }
    }
}

/// Lets one thread through at a time, in the order they came.
#[cfg(not(target_os = "linux"))]
#[derive(Default)]
struct Gate {
    /// The number the next one draws, and the one whose turn it is.
    turns: Mutex<(u64, u64)>,
    next: std::sync::Condvar,
}

#[cfg(not(target_os = "linux"))]
impl Gate {
    fn enter(&self) {
        let mut turns = self.turns.lock().unwrap_or_else(|e| e.into_inner());
        let mine = turns.0;
        turns.0 += 1;
        while turns.1 != mine {
            turns = self.next.wait(turns).unwrap_or_else(|e| e.into_inner());
        }
    }

    fn leave(&self) {
        self.turns.lock().unwrap_or_else(|e| e.into_inner()).1 += 1;
        self.next.notify_all();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn two_threads_take_turns_and_neither_is_passed_by() {
        let mut mine = Hold::new((0u64, 0u64));
        let mut other = mine.other();
        let thread = std::thread::spawn(move || {
            for _ in 0..20_000 {
                other.0 += 1;
                other.1 += 1;
                assert_eq!(other.0, other.1);
                other.leave();
            }
        });
        for _ in 0..20_000 {
            mine.0 += 1;
            mine.1 += 1;
            mine.leave();
        }
        thread.join().unwrap();
        assert_eq!(*mine, (40_000, 40_000));
    }

    #[test]
    fn the_other_has_it_as_soon_as_it_is_left_though_it_is_wanted_again_at_once() {
        let mut mine = Hold::new(false);
        let mut other = mine.other();
        assert!(!*mine);
        let thread = std::thread::spawn(move || *other = true);
        // It waits at the gate by now.
        std::thread::sleep(Duration::from_millis(50));
        mine.leave();
        assert!(*mine, "the other was passed by");
        assert!(mine.longest() >= Duration::from_millis(50));
        drop(mine);
        thread.join().unwrap();
    }

    #[test]
    fn what_was_held_when_an_end_went_is_there_for_the_other() {
        let mut mine = Hold::new(vec![1]);
        let other = mine.other();
        mine.push(2);
        drop(mine);
        assert_eq!(*other, [1, 2]);
    }
}
