//! Which tests may run at the same time. One that times the sound, or counts
//! underruns, fails when another keeps the processor busy.

use std::sync::{PoisonError, RwLock, RwLockReadGuard, RwLockWriteGuard};

static QUIET: RwLock<()> = RwLock::new(());

/// Held by a test that loads the computer or counts underruns: no other test
/// runs meanwhile. `cargo nextest` gives each test a process of its own, where
/// a lock means nothing, so there the test's name has to be in the group
/// `alone` in `core/.config/nextest.toml`.
pub fn alone() -> RwLockWriteGuard<'static, ()> {
    if let Ok(group) = std::env::var("NEXTEST_TEST_GROUP") {
        assert_eq!(group, "alone", "add this test to core/.config/nextest.toml");
    }
    QUIET.write().unwrap_or_else(PoisonError::into_inner)
}

/// Held by a test that only has to keep out of the way of those.
pub fn beside() -> RwLockReadGuard<'static, ()> {
    QUIET.read().unwrap_or_else(PoisonError::into_inner)
}
