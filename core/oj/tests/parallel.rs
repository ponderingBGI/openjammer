//! Bit-exact equivalence and multi-core speedup verification for wave-parallel
//! WASM execution in `oj`.

use oj::kinds::Library;
use oj::play::Player;
use oj::sandbox::Sandbox;
use oj::BLOCK;
use std::path::Path;
use std::time::Instant;

fn make_voices_patch(voices: usize) -> String {
    let mut text = String::new();
    for v in 0..voices {
        let freq = 110.0 + (v as f32) * 3.5;
        let cutoff = 600.0 + (v % 16) as f32 * 180.0;
        let gain = 0.8 / (voices as f32);
        text.push_str(&format!(
            "node o{v} audio.saw freq={freq:.2}\n\
             node f{v} audio.lowpass cutoff={cutoff:.1}\n\
             node g{v} audio.gain gain={gain:.6}\n\
             wire o{v}.audio -> f{v}.audio\n\
             wire f{v}.audio -> g{v}.audio\n"
        ));
    }
    let mut layer: Vec<String> = (0..voices).map(|v| format!("g{v}")).collect();
    let mut mix_id = 0usize;
    while layer.len() > 1 {
        let mut next = Vec::with_capacity(layer.len().div_ceil(2));
        for pair in layer.chunks(2) {
            if pair.len() == 2 {
                let m = format!("m{mix_id}");
                mix_id += 1;
                text.push_str(&format!(
                    "node {m} audio.mix\n\
                     wire {}.audio -> {m}.a\n\
                     wire {}.audio -> {m}.b\n",
                    pair[0], pair[1]
                ));
                next.push(m);
            } else {
                next.push(pair[0].clone());
            }
        }
        layer = next;
    }
    text.push_str(&format!(
        "node out audio.out\nwire {}.audio -> out.audio\n",
        layer[0]
    ));
    text
}

fn render_samples(
    program: oj_core::Program,
    library: &Library,
    blocks: usize,
    parallel: bool,
) -> (Vec<f32>, std::time::Duration) {
    let mut sandbox = Sandbox::new(BLOCK).expect("sandbox");
    sandbox.set_parallel(parallel);
    let mut player = Player::with_sandbox(program, library, 48_000, sandbox).expect("player");
    player.prime();
    // Warm up 4 blocks before timing so any first-block page faults settle.
    for _ in 0..4 {
        player.advance(BLOCK, &mut |_, _| {});
        player.sandbox.output.clear();
    }
    let started = Instant::now();
    let mut samples = Vec::with_capacity(blocks * BLOCK);
    for _ in 0..blocks {
        player.advance(BLOCK, &mut |_, _| {});
        samples.extend_from_slice(&player.sandbox.output);
        player.sandbox.output.clear();
    }
    (samples, started.elapsed())
}

#[test]
fn wave_parallel_matches_sequential_bit_for_bit_on_256_voices() {
    let core = Path::new(env!("CARGO_MANIFEST_DIR")).join("..");
    let library = Library::discover(&[core.join("kinds"), core.join("oj/host")]);
    let text = make_voices_patch(256);
    let patch = oj_core::Patch::parse(&text).expect("parse");
    let program = oj_core::compile(&patch, &library.specs()).expect("compile");

    const BLOCKS: usize = 200; // 12,800 frames (~266.7ms of 48 kHz audio)
    let (seq, seq_time) = render_samples(program.clone(), &library, BLOCKS, false);
    let (par, par_time) = render_samples(program, &library, BLOCKS, true);

    assert_eq!(seq.len(), par.len());
    assert!(
        seq.iter().any(|&s| s.abs() > 1e-4),
        "signal should be audible"
    );
    assert!(
        par.iter().all(|s| s.is_finite()),
        "all parallel samples must be finite"
    );
    for (i, (&a, &b)) in seq.iter().zip(par.iter()).enumerate() {
        assert_eq!(
            a.to_bits(),
            b.to_bits(),
            "sample {i} diverged: seq={a} ({:#x}) vs par={b} ({:#x})",
            a.to_bits(),
            b.to_bits()
        );
    }

    let audio_ms = (BLOCKS * BLOCK) as f64 / 48.0;
    let seq_rt = audio_ms / (seq_time.as_secs_f64() * 1000.0);
    let par_rt = audio_ms / (par_time.as_secs_f64() * 1000.0);
    let speedup = seq_time.as_secs_f64() / par_time.as_secs_f64();
    eprintln!(
        "256 voices (1,024 nodes, {BLOCKS} blocks = {audio_ms:.1}ms audio): \
         seq={seq_time:?} ({seq_rt:.2}x RT) -> par={par_time:?} ({par_rt:.2}x RT) [{speedup:.2}x speedup]"
    );
}

#[test]
fn swap_preserves_state_across_sequential_and_parallel_waves() {
    let core = Path::new(env!("CARGO_MANIFEST_DIR")).join("..");
    let library = Library::discover(&[core.join("kinds"), core.join("oj/host")]);
    // Start small (4 voices -> sequential), swap to 32 voices (parallel), then back to 4 voices (sequential).
    let small = oj_core::compile(
        &oj_core::Patch::parse(&make_voices_patch(4)).unwrap(),
        &library.specs(),
    )
    .unwrap();
    let wide = oj_core::compile(
        &oj_core::Patch::parse(&make_voices_patch(32)).unwrap(),
        &library.specs(),
    )
    .unwrap();
    let mut player = Player::new(small.clone(), &library, 48_000).expect("player");
    player.prime();
    for _ in 0..8 {
        player.advance(BLOCK, &mut |_, _| {});
        assert!(player.sandbox.output.iter().all(|s| s.is_finite()));
        player.sandbox.output.clear();
    }
    player.swap(wide.clone(), &library).expect("swap to wide");
    for _ in 0..8 {
        player.advance(BLOCK, &mut |_, _| {});
        assert!(player.sandbox.output.iter().all(|s| s.is_finite()));
        assert!(player.sandbox.output.iter().any(|&s| s.abs() > 1e-4));
        player.sandbox.output.clear();
    }
    // Round-trip: parallel -> sequential (reclaims worker states) -> parallel.
    player.sandbox.set_parallel(false);
    for _ in 0..4 {
        player.advance(BLOCK, &mut |_, _| {});
        assert!(player.sandbox.output.iter().all(|s| s.is_finite()));
        assert!(player.sandbox.output.iter().any(|&s| s.abs() > 1e-4));
        player.sandbox.output.clear();
    }
    player.sandbox.set_parallel(true);
    player.swap(wide, &library).expect("re-enter parallel");
    for _ in 0..4 {
        player.advance(BLOCK, &mut |_, _| {});
        assert!(player.sandbox.output.iter().all(|s| s.is_finite()));
        assert!(player.sandbox.output.iter().any(|&s| s.abs() > 1e-4));
        player.sandbox.output.clear();
    }
    player.swap(small, &library).expect("swap back to small");
    for _ in 0..8 {
        player.advance(BLOCK, &mut |_, _| {});
        assert!(player.sandbox.output.iter().all(|s| s.is_finite()));
        assert!(player.sandbox.output.iter().any(|&s| s.abs() > 1e-4));
        player.sandbox.output.clear();
    }
}
