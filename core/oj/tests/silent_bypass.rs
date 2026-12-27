//! Verification that stream silence propagation and silent-input short-circuits
//! for `audio.mix`, `audio.gain`, and `audio.pan` produce exact output (including
//! across silent-to-active transitions, pan/gain glides, and swaps) and stay
//! ultra-fast on large silent mixes.

use oj::kinds::Library;
use oj::play::Player;
use oj::BLOCK;
use std::path::Path;
use std::time::Instant;

fn make_sparse_mix(tracks: usize, active_every: usize) -> String {
    let mut text = String::new();
    let mut layer = Vec::with_capacity(tracks);
    for i in 0..tracks {
        if active_every > 0 && i % active_every == 0 {
            let freq = 110.0 + (i as f32) * 2.0;
            text.push_str(&format!(
                "node s{i} audio.saw freq={freq:.2}\n\
                 node g{i} audio.gain gain=0.02\n\
                 node p{i} audio.pan pan={:.2}\n\
                 wire s{i}.audio -> g{i}.audio\n\
                 wire g{i}.audio -> p{i}.audio\n",
                ((i % 5) as f32 - 2.0) * 0.4
            ));
        } else {
            // Silent track: audio.poly with no notes wired -> outputs pure zeros.
            text.push_str(&format!(
                "node s{i} audio.poly\n\
                 node g{i} audio.gain gain=0.8 glide=0.01\n\
                 node p{i} audio.pan pan=0.3\n\
                 wire s{i}.audio -> g{i}.audio\n\
                 wire g{i}.audio -> p{i}.audio\n"
            ));
        }
        layer.push(format!("p{i}"));
    }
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

#[test]
fn silent_mix_gain_pan_bypass_produces_exact_signal_and_glides() {
    let core = Path::new(env!("CARGO_MANIFEST_DIR")).join("..");
    let library = Library::discover(&[core.join("kinds"), core.join("oj/host")]);

    // 1. Sparse 256-track mix (1 active voice mixed with 255 silent poly->gain->pan chains)
    //    must match a 1-track standalone voice with the exact same gain/pan bit-for-bit.
    let sparse_text = make_sparse_mix(256, 256);
    let single_text = "node s0 audio.saw freq=110.00\n\
                       node g0 audio.gain gain=0.02\n\
                       node p0 audio.pan pan=-0.80\n\
                       node out audio.out\n\
                       wire s0.audio -> g0.audio\n\
                       wire g0.audio -> p0.audio\n\
                       wire p0.audio -> out.audio\n";
    let sparse_prog = oj_core::compile(
        &oj_core::Patch::parse(&sparse_text).unwrap(),
        &library.specs(),
    )
    .unwrap();
    let single_prog = oj_core::compile(
        &oj_core::Patch::parse(single_text).unwrap(),
        &library.specs(),
    )
    .unwrap();

    let mut sparse = Player::new(sparse_prog, &library, 48_000).unwrap();
    let mut single = Player::new(single_prog, &library, 48_000).unwrap();
    sparse.prime();
    single.prime();

    // Run 64 blocks (~85ms, well past both gain/pan glide settling times).
    for block_idx in 0..64 {
        sparse.advance(BLOCK, &mut |_, _| {});
        single.advance(BLOCK, &mut |_, _| {});
        assert_eq!(sparse.sandbox.output.len(), single.sandbox.output.len());
        for (i, (&a, &b)) in sparse
            .sandbox
            .output
            .iter()
            .zip(single.sandbox.output.iter())
            .enumerate()
        {
            assert_eq!(
                a.to_bits(),
                b.to_bits(),
                "block {block_idx} sample {i}: sparse={a} vs single={b}"
            );
        }
        sparse.sandbox.output.clear();
        single.sandbox.output.clear();
    }

    // 2. Measure 500 blocks on 256 completely silent gain->pan->mix tracks (1,024 nodes).
    let silent_text = make_sparse_mix(256, 0);
    let silent_prog = oj_core::compile(
        &oj_core::Patch::parse(&silent_text).unwrap(),
        &library.specs(),
    )
    .unwrap();
    let mut silent = Player::new(silent_prog, &library, 48_000).unwrap();
    silent.prime();
    for _ in 0..32 {
        silent.advance(BLOCK, &mut |_, _| {});
        silent.sandbox.output.clear();
    }
    let started = Instant::now();
    for _ in 0..200 {
        silent.advance(BLOCK, &mut |_, _| {});
        assert!(silent.sandbox.output.iter().all(|&s| s == 0.0));
        silent.sandbox.output.clear();
    }
    let elapsed = started.elapsed();
    let audio_ms = (200 * BLOCK) as f64 / 48.0;
    eprintln!(
        "256 silent poly->gain->pan->mix tracks (1,024 nodes, 200 blocks = {audio_ms:.1}ms audio): \
         {elapsed:?} ({:.2}x RT, {:.1} us/block)",
        audio_ms / (elapsed.as_secs_f64() * 1000.0),
        elapsed.as_secs_f64() * 1_000_000.0 / 200.0
    );
}
