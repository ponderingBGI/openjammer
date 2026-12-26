//! Per-block latency percentile and page-fault benchmark for OpenJammer core.

use oj::blobs::Store;
use oj::kinds::{self, Library};
use oj::play::Player;
use oj::sandbox::Sandbox;
use oj::timeline;
use oj::transport::Command;
use oj::BLOCK;
use oj_core::{compile, Patch};
use std::path::Path;
use std::time::Instant;

fn percentile(sorted: &[f64], p: f64) -> f64 {
    if sorted.is_empty() {
        return 0.0;
    }
    let idx = ((sorted.len() as f64 - 1.0) * p).round() as usize;
    sorted[idx.min(sorted.len() - 1)]
}

fn summarize(label: &str, samples_us: &mut [f64], faults: i64) {
    samples_us.sort_by(|a, b| a.total_cmp(b));
    let mean = samples_us.iter().sum::<f64>() / samples_us.len().max(1) as f64;
    let p50 = percentile(samples_us, 0.50);
    let p95 = percentile(samples_us, 0.95);
    let p99 = percentile(samples_us, 0.99);
    let p999 = percentile(samples_us, 0.999);
    let max = samples_us.last().copied().unwrap_or(0.0);
    let over = samples_us.iter().filter(|&&x| x > 1333.33).count();
    println!(
        "{label}: n={} p50={p50:.1}us p95={p95:.1}us p99={p99:.1}us p99.9={p999:.1}us max={max:.1}us mean={mean:.1}us ({:.1}% of 1333us) over_1333us={over} minflt={faults}",
        samples_us.len(),
        mean / 13.3333
    );
}

fn main() {
    let patch_arg = std::env::args()
        .nth(1)
        .expect("usage: bench_blocks <path/to/bench.oj>");
    let patch_path = Path::new(&patch_arg);
    let rate: u32 = 48_000;

    let t0 = Instant::now();
    let library = Library::discover(&kinds::roots(Some(patch_path), &[]));
    let t_disc = t0.elapsed();
    let specs = library.specs();
    let t_specs = t0.elapsed() - t_disc;
    let text = std::fs::read_to_string(patch_path).expect("read patch");
    let patch = Patch::parse_with(&text, &specs).expect("parse patch");
    let program = compile(&patch, &specs).expect("compile patch");
    let t_comp = t0.elapsed() - t_disc - t_specs;

    let mut sandbox = Sandbox::new(BLOCK).expect("sandbox");
    sandbox.live = true;
    sandbox.plugins.live = true;
    let (song, problems) = timeline::load(patch_path);
    assert!(problems.is_empty(), "song problems: {problems:?}");
    sandbox.set_song(song);

    let mut player = Player::with_sandbox(program, &library, rate, sandbox).expect("player");
    let mut store = Store::beside(patch_path);
    let lacking = player.stock(&mut store);
    assert!(lacking.is_empty(), "lacking blobs: {lacking:?}");
    player.prime();
    player.warm_audio(usize::MAX);
    let t_ready = t0.elapsed();
    println!(
        "LOAD: discover={:.1}ms specs={:.1}ms compile={:.1}ms total_ready={:.1}ms",
        t_disc.as_secs_f64() * 1000.0,
        t_specs.as_secs_f64() * 1000.0,
        t_comp.as_secs_f64() * 1000.0,
        t_ready.as_secs_f64() * 1000.0
    );

    // Warm up plugins to finish async opening
    for _ in 0..20 {
        player.advance(BLOCK, &mut |_, _| {});
        player.sandbox.output.clear();
        std::thread::sleep(std::time::Duration::from_millis(2));
    }

    // Start transport and measure first 200 blocks (startup page faults!)
    player
        .sandbox
        .transports
        .ask("transport", Command::Play)
        .expect("play");

    let mut cold = Vec::with_capacity(200);
    let f_before = oj_wire::held_up()[0];
    for _ in 0..200 {
        let b0 = Instant::now();
        player.advance(BLOCK, &mut |_, _| {});
        player.sandbox.output.clear();
        cold.push(b0.elapsed().as_secs_f64() * 1e6);
    }
    let f_cold = oj_wire::held_up()[0] - f_before;
    summarize("PLAY_FIRST_200", &mut cold, f_cold);

    // Steady playback: 3000 blocks (4 seconds at 48 kHz)
    let mut steady = Vec::with_capacity(3000);
    let f_before = oj_wire::held_up()[0];
    for _ in 0..3000 {
        let b0 = Instant::now();
        player.advance(BLOCK, &mut |_, _| {});
        player.sandbox.output.clear();
        steady.push(b0.elapsed().as_secs_f64() * 1e6);
    }
    let f_steady = oj_wire::held_up()[0] - f_before;
    summarize("PLAY_STEADY_3000", &mut steady, f_steady);

    // Live edit: add a new recorded instrument (instrument.harp) and measure swap + next 200 blocks
    let extra = "\nnode harp instrument.harp level=0.6 room=0.15\n\
                 node mix_extra audio.mix\n\
                 wire master.audio -> mix_extra.b\n\
                 wire harp.audio -> mix_extra.a\n\
                 wire mix_extra.audio -> out.audio\n";
    let edited_text = text.replace("wire master.audio -> out.audio", "") + extra;
    let edited_patch = Patch::parse_with(&edited_text, &specs).expect("parse edited");

    let t_edit = Instant::now();
    let edited_program = compile(&edited_patch, &specs).expect("compile edited");
    let looker = player.sandbox.looker.clone();
    let looked = looker.look(&edited_program, &library);
    let t_off = t_edit.elapsed();

    let t_swap0 = Instant::now();
    let f_swap_before = oj_wire::held_up()[0];
    player
        .swap_stocked_within(edited_program, &library, &looked, &mut store, 1 << 20)
        .expect("swap");
    let t_swap = t_swap0.elapsed();
    let f_swap = oj_wire::held_up()[0] - f_swap_before;
    // Also simulate stocking and incremental staging of the new harp blob
    // (as serve.rs warm_step does between audio blocks)
    let stored = player.engine().stored();
    for (hash, given) in stored {
        if !given {
            if let Ok(blob) = store.get(&hash) {
                while !player.stage_blob(&hash, &blob, 128 << 10) {}
                player.give(&hash, &blob);
            }
        }
    }
    while !player.warm_audio(128 << 10) {}
    println!(
        "EDIT_ADD_HARP: off_thread={:.2}ms swap_hold={:.2}ms swap_minflt={f_swap}",
        t_off.as_secs_f64() * 1000.0,
        t_swap.as_secs_f64() * 1000.0
    );

    let mut after_edit = Vec::with_capacity(200);
    let f_before = oj_wire::held_up()[0];
    for _ in 0..200 {
        let b0 = Instant::now();
        player.advance(BLOCK, &mut |_, _| {});
        player.sandbox.output.clear();
        after_edit.push(b0.elapsed().as_secs_f64() * 1e6);
    }
    let f_after = oj_wire::held_up()[0] - f_before;
    summarize("AFTER_EDIT_200", &mut after_edit, f_after);

    // Micro-bench 1: tap (2 seconds of stereo 48 kHz = 96,000 frames)
    let piece = oj_core::Piece {
        frame: 123456,
        channels: 2,
        samples: vec![0.25f32; 96_000 * 2],
    };
    let t_tap = Instant::now();
    let said = piece.say(48_000);
    let tap_ms = t_tap.elapsed().as_secs_f64() * 1000.0;
    println!("MICRO_TAP_2S: say={tap_ms:.2}ms len={}", said.len());

    // Micro-bench 2: Library::shared_specs() + Arc::clone with 15 big synthetic plugins (1500 params each)
    let mut big_lib = library.clone();
    for p in 0..15 {
        let mut manifest = format!(
            "kind plugin.clap.big{p}\nin audio stream formats=2\nout audio stream formats=2\n"
        );
        for k in 0..1500 {
            manifest.push_str(&format!("in p{k} value default=0.5 min=0 max=1 unit=x\n"));
        }
        let spec = oj_core::parse_kind(&manifest).unwrap();
        let mut f = (*big_lib.kinds["audio.gain"]).clone();
        f.spec = spec;
        f.dir = None;
        big_lib
            .kinds
            .insert(format!("plugin.clap.big{p}"), std::sync::Arc::new(f));
    }
    // Simulate background discover caching specs once
    let sp0 = big_lib.shared_specs();
    let t_sp = Instant::now();
    let sp1 = std::sync::Arc::clone(&sp0);
    let specs_ms = t_sp.elapsed().as_secs_f64() * 1000.0;
    let t_cl = Instant::now();
    let running = std::sync::Arc::clone(&sp1);
    let clone_ms = t_cl.elapsed().as_secs_f64() * 1000.0;
    let t_dr = Instant::now();
    drop(running);
    drop(sp1);
    let drop_ms = t_dr.elapsed().as_secs_f64() * 1000.0;
    drop(sp0);
    println!("MICRO_BIG_PLUGINS: shared_specs={specs_ms:.4}ms arc_clone={clone_ms:.4}ms drop_ref={drop_ms:.4}ms");

    // Micro-bench 3: song ops (change_known + Song::clone + Song::update + set_song) on 72-bar song
    let song_path = oj::timeline::file(patch_path);
    let (_, mut song_patch) = oj::timeline::read_file(&song_path).unwrap();
    let ops: Vec<oj_core::Op> = (0..50)
        .map(|k| {
            oj_core::Op::parse(&format!(
                "node m_piano.mb_{k} note of=\"m_piano\" at={} len=240 key={} vel=80",
                k * 240,
                60 + (k % 12)
            ))
            .unwrap()
            .unwrap()
        })
        .collect();
    let t_s = Instant::now();
    let (_, mut reread) = oj::timeline::read_file(&song_path).unwrap();
    let t_read = t_s.elapsed();
    let sound = oj::timeline::check(&reread).is_ok();
    let t_chk = t_s.elapsed() - t_read;
    let changed = oj_timeline::host::change_known(&mut reread, &ops, sound).unwrap();
    let t_chg = t_s.elapsed() - t_read - t_chk;
    let mut playing = player.sandbox.song().clone();
    let t_sclone = t_s.elapsed() - t_read - t_chk - t_chg;
    if let Some((before, after)) = &changed.touched {
        playing.update(&reread, before, after);
    }
    let t_upd = t_s.elapsed() - t_read - t_chk - t_chg - t_sclone;
    player.sandbox.set_song(playing);
    let t_set = t_s.elapsed() - t_read - t_chk - t_chg - t_sclone - t_upd;
    let _ = song_patch.apply_all(&ops);
    println!(
        "MICRO_SONG_OPS_50: read={:.2}ms check={:.2}ms change_known={:.2}ms song_clone={:.2}ms update={:.2}ms set_song={:.2}ms total={:.2}ms",
        t_read.as_secs_f64() * 1000.0,
        t_chk.as_secs_f64() * 1000.0,
        t_chg.as_secs_f64() * 1000.0,
        t_sclone.as_secs_f64() * 1000.0,
        t_upd.as_secs_f64() * 1000.0,
        t_set.as_secs_f64() * 1000.0,
        t_s.elapsed().as_secs_f64() * 1000.0,
    );
}
