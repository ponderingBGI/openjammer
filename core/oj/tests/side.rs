//! A node routed to a sound device of its own costs the engine's thread no
//! memory while it plays: each block is written to the side device's ring
//! and its bus without making or freeing any, from the first block on, and
//! the device is given its ring without a lock or a message that makes some.
//!
//! What this thread makes and frees is counted by an allocator of this test
//! alone; the side device's own thread is not counted, and may.

use oj::side::Sides;
use oj::BLOCK;
use std::alloc::{GlobalAlloc, Layout, System};
use std::cell::Cell;
use std::collections::HashMap;
use std::path::Path;
use std::time::{Duration, Instant};

struct Counting;

thread_local! {
    /// What this thread made, made bigger or freed so far.
    static MADE: Cell<u64> = const { Cell::new(0) };
}

fn count() {
    let _ = MADE.try_with(|made| made.set(made.get() + 1));
}

fn made() -> u64 {
    MADE.with(Cell::get)
}

// SAFETY: every call is passed on to the system's allocator as it is.
unsafe impl GlobalAlloc for Counting {
    unsafe fn alloc(&self, layout: Layout) -> *mut u8 {
        count();
        unsafe { System.alloc(layout) }
    }

    unsafe fn alloc_zeroed(&self, layout: Layout) -> *mut u8 {
        count();
        unsafe { System.alloc_zeroed(layout) }
    }

    unsafe fn realloc(&self, ptr: *mut u8, layout: Layout, new_size: usize) -> *mut u8 {
        count();
        unsafe { System.realloc(ptr, layout, new_size) }
    }

    unsafe fn dealloc(&self, ptr: *mut u8, layout: Layout) {
        count();
        unsafe { System.dealloc(ptr, layout) }
    }
}

#[global_allocator]
static COUNTING: Counting = Counting;

#[test]
fn a_routed_node_costs_the_engines_thread_no_memory_from_its_first_block() {
    // The whole of what the engine does with a side device: its blocks are
    // written as the main device's clock would ask, here at the main rate,
    // and between them it hears the device's thread.
    // SAFETY: no sound card was opened yet, and the other test here leaves the environment alone.
    unsafe { std::env::set_var(oj::sound::TEST_DEVICES, "1") };
    let main = oj::sound::Format::new(48_000, 2, oj::sound::LATENCY_MS);
    let mut sides = Sides::new(48_000);
    sides.follow_main(Some("null"), 48_000, oj::sound::LATENCY_MS, main);
    // At another rate, so that every block is resampled.
    assert!(sides.set("click", Some("null-44100".into())));
    let bus: Vec<f32> = (0..BLOCK * 2).map(|n| (n % 7) as f32 * 0.05).collect();
    let buses = vec![bus];
    let each = Duration::from_secs_f64(BLOCK as f64 / 48_000.0);
    let (mut blocks, mut in_push) = (0u64, 0u64);
    let mut playing_since: Option<u64> = None;
    let mut next = Instant::now();
    let until = Instant::now() + Duration::from_secs(10);
    // Until the device has played for a second of blocks.
    while playing_since.is_none_or(|since| blocks < since + 750) {
        assert!(Instant::now() < until, "{:?}", sides.describe());
        sides.news();
        if playing_since.is_none() && sides.describe()[0].contains("state=playing") {
            playing_since = Some(blocks);
        }
        let before = made();
        sides.push(&buses, 2, BLOCK, false);
        in_push += made() - before;
        blocks += 1;
        next += each;
        std::thread::sleep(next.saturating_duration_since(Instant::now()));
    }
    assert_eq!(
        in_push, 0,
        "the engine made memory for a side device's block"
    );
    let said = sides.describe().remove(0);
    assert!(said.contains("underruns=0"), "{said}");
    sides.end();
}

#[test]
fn a_routed_bus_is_made_without_memory_from_its_first_block() {
    let path = Path::new(env!("CARGO_TARGET_TMPDIR")).join("side-bus.oj");
    let text = "node osc audio.sine freq=440\nnode out audio.out\nnode click audio.out\n\
                wire osc.audio -> out.audio\nwire osc.audio -> click.audio\n";
    let loaded = oj::parse(&path, text, &[]).unwrap();
    let program = oj_core::compile(&loaded.patch, &loaded.library.specs()).unwrap();
    let mut player = oj::play::Player::new(program, &loaded.library, 48_000).unwrap();
    player.prime();
    // As the service plays: each block's sound is taken, and let go.
    let block = |player: &mut oj::play::Player| {
        let before = made();
        player.advance(BLOCK, &mut |_, _| {});
        let sandbox = &mut player.sandbox;
        sandbox.output.clear();
        sandbox.buses.iter_mut().for_each(Vec::clear);
        made() - before
    };
    for _ in 0..8 {
        block(&mut player);
    }
    let unrouted = block(&mut player);
    assert_eq!(unrouted, 0, "a block of the patch made memory");
    let routes = HashMap::from([("click".to_string(), 0)]);
    player.sandbox.route(routes, 1);
    let first = block(&mut player);
    assert_eq!(first, 0, "the first block of a routed bus made memory");
    let later: u64 = (0..8).map(|_| block(&mut player)).sum();
    assert_eq!(later, 0);
    // The bus has the routed node, the main output the other.
    player.advance(BLOCK, &mut |_, _| {});
    let sandbox = &player.sandbox;
    assert_eq!(sandbox.buses[0].len(), BLOCK * sandbox.channels);
    assert_eq!(sandbox.output.len(), BLOCK * sandbox.channels);
    assert!(sandbox.buses[0].iter().any(|s| s.abs() > 0.01));
}
