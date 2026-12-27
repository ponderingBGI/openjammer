//! Comprehensive core audio engine, timeline, hot-swap, allocation, memory, and
//! offline render benchmark suite for OpenJammer.
//!
//! Synthesizes deterministic huge songs (100 -> 500 -> 1,000+ simultaneous
//! instruments/tracks, tens/hundreds of thousands of notes, automation lanes)
//! using shipped self-contained WASM kinds, measures realtime audio-block
//! latency against 64/128/256-sample budgets at 48 kHz, verifies zero audio-path
//! heap allocations on the engine thread, collects per-kind CPU hotspots via
//! `oj::cost::Costs`, measures incremental patch hot-swaps and timeline edits,
//! measures offline WAV render throughput (x realtime), and emits structured
//! JSON plus a Markdown summary table.
//!
//! Usage:
//!   cargo run --release -p oj --example bench_core -- \
//!     --tracks 100,500,1000 --notes-per-track 100 --active-ratio 0.25 \
//!     --automation-lanes 64 --json /tmp/core-baseline.json

use oj::cost::Costs;
use oj::kinds::{self, Library};
use oj::play::Player;
use oj::sandbox::Sandbox;
use oj::transport::Command;
use oj::BLOCK;
use oj_core::{compile, Op, Patch};
use oj_timeline::Song;
use serde_json::{json, Value};
use std::alloc::{GlobalAlloc, Layout, System};
use std::cell::Cell;
use std::collections::HashMap;
use std::fmt::Write as _;
use std::path::PathBuf;
use std::time::Instant;

const SAMPLE_RATE: u32 = 48_000;
const PPQ: u32 = 960;
const BAR_TICKS: u32 = PPQ * 4;

// ---- Thread-local allocation counter (same safe pattern as core/oj/tests/side.rs) ----

struct Counting;

thread_local! {
    static COUNTING_ON: Cell<bool> = const { Cell::new(false) };
    static ALLOC_CALLS: Cell<u64> = const { Cell::new(0) };
}

#[inline]
fn record_alloc() {
    let _ = COUNTING_ON.try_with(|on| {
        if on.get() {
            let _ = ALLOC_CALLS.try_with(|n| n.set(n.get() + 1));
        }
    });
}

fn measure_allocs<R>(f: impl FnOnce() -> R) -> (R, u64) {
    ALLOC_CALLS.with(|n| n.set(0));
    COUNTING_ON.with(|on| on.set(true));
    let out = f();
    COUNTING_ON.with(|on| on.set(false));
    let calls = ALLOC_CALLS.with(Cell::get);
    (out, calls)
}

// SAFETY: every call forwards directly to `System`.
unsafe impl GlobalAlloc for Counting {
    unsafe fn alloc(&self, layout: Layout) -> *mut u8 {
        record_alloc();
        unsafe { System.alloc(layout) }
    }

    unsafe fn alloc_zeroed(&self, layout: Layout) -> *mut u8 {
        record_alloc();
        unsafe { System.alloc_zeroed(layout) }
    }

    unsafe fn realloc(&self, ptr: *mut u8, layout: Layout, new_size: usize) -> *mut u8 {
        record_alloc();
        unsafe { System.realloc(ptr, layout, new_size) }
    }

    unsafe fn dealloc(&self, ptr: *mut u8, layout: Layout) {
        record_alloc();
        unsafe { System.dealloc(ptr, layout) }
    }
}

#[global_allocator]
static GLOBAL_ALLOC: Counting = Counting;

// ---- CLI configuration ----

#[derive(Clone, Copy, PartialEq, Eq)]
enum Topology {
    Tree,
    Chain,
}

impl Topology {
    fn as_str(self) -> &'static str {
        match self {
            Topology::Tree => "tree",
            Topology::Chain => "chain",
        }
    }
}

struct Config {
    tracks: Vec<usize>,
    notes_per_track: usize,
    active_ratio: f64,
    automation_lanes: usize,
    blocks: usize,
    warmup_blocks: usize,
    render_seconds: f64,
    topology: Topology,
    json_out: Option<PathBuf>,
    write_dir: Option<PathBuf>,
}

impl Default for Config {
    fn default() -> Self {
        Self {
            tracks: vec![100, 500, 1000],
            notes_per_track: 100,
            active_ratio: 0.25,
            automation_lanes: 64,
            blocks: 320,
            warmup_blocks: 64,
            render_seconds: 2.0,
            topology: Topology::Tree,
            json_out: None,
            write_dir: None,
        }
    }
}

fn parse_args() -> Config {
    let mut cfg = Config::default();
    let mut args = std::env::args().skip(1);
    while let Some(arg) = args.next() {
        match arg.as_str() {
            "--quick" => {
                cfg.tracks = vec![10, 100, 500];
                cfg.notes_per_track = 64;
                cfg.blocks = 160;
                cfg.render_seconds = 1.0;
            }
            "--tracks" => {
                let val = args.next().expect("--tracks requires comma-separated ints");
                cfg.tracks = val
                    .split(',')
                    .filter(|s| !s.is_empty())
                    .map(|s| s.parse::<usize>().expect("invalid track count"))
                    .collect();
            }
            "--notes-per-track" => {
                cfg.notes_per_track = args
                    .next()
                    .expect("--notes-per-track requires a value")
                    .parse()
                    .expect("invalid --notes-per-track");
            }
            "--active-ratio" => {
                cfg.active_ratio = args
                    .next()
                    .expect("--active-ratio requires 0.0..=1.0")
                    .parse::<f64>()
                    .expect("invalid --active-ratio")
                    .clamp(0.0, 1.0);
            }
            "--automation-lanes" => {
                cfg.automation_lanes = args
                    .next()
                    .expect("--automation-lanes requires a value")
                    .parse()
                    .expect("invalid --automation-lanes");
            }
            "--blocks" => {
                cfg.blocks = args
                    .next()
                    .expect("--blocks requires a value")
                    .parse()
                    .expect("invalid --blocks");
            }
            "--render-seconds" => {
                cfg.render_seconds = args
                    .next()
                    .expect("--render-seconds requires a value")
                    .parse()
                    .expect("invalid --render-seconds");
            }
            "--topology" => {
                cfg.topology = match args
                    .next()
                    .expect("--topology requires tree|chain")
                    .as_str()
                {
                    "tree" => Topology::Tree,
                    "chain" => Topology::Chain,
                    other => panic!("unknown topology: {other} (expected tree|chain)"),
                };
            }
            "--json" => {
                cfg.json_out = Some(PathBuf::from(args.next().expect("--json requires a path")));
            }
            "--write-dir" => {
                cfg.write_dir = Some(PathBuf::from(
                    args.next().expect("--write-dir requires a directory"),
                ));
            }
            "--help" | "-h" => {
                eprintln!(
                    "Usage: bench_core [--quick] [--tracks 100,500,1000] \
                     [--notes-per-track 100] [--active-ratio 0.25] \
                     [--automation-lanes 64] [--blocks 320] \
                     [--render-seconds 2.0] [--topology tree|chain] \
                     [--json out.json] [--write-dir dir]"
                );
                std::process::exit(0);
            }
            other => panic!("unknown argument: {other}"),
        }
    }
    assert!(
        !cfg.tracks.is_empty() && cfg.tracks.iter().all(|&t| t > 0),
        "--tracks must contain positive integers"
    );
    assert!(cfg.blocks > 0, "--blocks must be > 0");
    assert!(
        cfg.render_seconds.is_finite() && cfg.render_seconds > 0.0,
        "--render-seconds must be finite and > 0"
    );
    cfg
}

// ---- Memory helper (Linux /proc/self/status) ----

fn read_memory_mib() -> (Option<f64>, Option<f64>) {
    let Ok(text) = std::fs::read_to_string("/proc/self/status") else {
        return (None, None);
    };
    let parse_kb = |prefix: &str| -> Option<f64> {
        text.lines()
            .find_map(|line| line.strip_prefix(prefix))
            .and_then(|rest| rest.split_whitespace().next())
            .and_then(|num| num.parse::<f64>().ok())
            .map(|kb| (kb / 1024.0 * 10.0).round() / 10.0)
    };
    (parse_kb("VmRSS:"), parse_kb("VmHWM:"))
}

// ---- Deterministic synthetic huge song + timeline generator ----

struct SyntheticSet {
    patch_text: String,
    song_text: String,
    master_out_node: String,
    total_notes: usize,
    active_tracks: usize,
    automation_lanes: usize,
    first_track_midi: String,
}

fn instrument_kind_for(index: usize) -> (&'static str, &'static str) {
    match index % 4 {
        0 => ("audio.poly", "level=0.25 attack=0.005 release=0.15"),
        1 => ("audio.pluck", "level=0.35 decay=0.3"),
        2 => ("audio.drums", "level=0.5"),
        _ => ("audio.synth", "level=0.22 cutoff=1800 unison=1"),
    }
}

fn generate_set(
    tracks: usize,
    notes_per_track: usize,
    active_ratio: f64,
    requested_lanes: usize,
    topology: Topology,
) -> SyntheticSet {
    let tracks = tracks.max(1);
    let active_tracks = ((tracks as f64 * active_ratio).round() as usize)
        .clamp(usize::from(active_ratio > 0.0), tracks);
    let bars = ((notes_per_track / 4).max(8)) as u32;
    let song_ticks = bars * BAR_TICKS;
    let loop_beats = bars * 4;

    let mut patch = String::with_capacity(tracks * 320);
    let mut song = String::with_capacity(tracks * notes_per_track * 64 + tracks * 160);

    let _ = writeln!(
        patch,
        "node transport ctl.transport autoplay=0 bpm=120 loop=1 loop_to={loop_beats}"
    );
    let _ = writeln!(song, "node song song name=\"Bench_{tracks}\" ppq={PPQ}");

    let mut mix_inputs: Vec<String> = Vec::with_capacity(tracks);
    let mut total_notes = 0usize;

    for i in 0..tracks {
        let tid = format!("t{i}");
        let iid = format!("i{i}");
        let pan_id = format!("p{i}");
        let gain_id = format!("g{i}");
        let (kind, params) = instrument_kind_for(i);

        let _ = writeln!(patch, "node {tid} timeline.track");
        let _ = writeln!(patch, "node {iid} {kind} {params}");
        let _ = writeln!(patch, "node {pan_id} audio.pan");
        let _ = writeln!(patch, "node {gain_id} audio.gain glide=0.01");
        let _ = writeln!(patch, "wire transport.beat -> {tid}.clock");
        let _ = writeln!(patch, "wire {tid}.notes -> {iid}.notes");
        let _ = writeln!(patch, "wire {iid}.audio -> {pan_id}.audio");
        let _ = writeln!(patch, "wire {pan_id}.audio -> {gain_id}.audio");
        let _ = writeln!(patch, "wire {tid}.pan -> {pan_id}.pan");
        let _ = writeln!(patch, "wire {tid}.level -> {gain_id}.gain");
        mix_inputs.push(gain_id);

        let midi_id = format!("m{i}");
        let clip_id = format!("c{i}");
        let gain = 1.0 / (tracks as f32).sqrt().max(1.0);
        let pan = ((i as f32 * 0.618_034) % 2.0) - 1.0;
        let _ = writeln!(
            song,
            "node {tid} track name=\"Track {i}\" order={i} gain={gain:.4} pan={pan:.3}"
        );
        let _ = writeln!(song, "node {midi_id} midi name=\"M{i}\" len={song_ticks}");

        // Active tracks play from bar 1 onward so voices sound during benchmark
        // blocks; idle tracks hold their notes far later in the song (past bar 4)
        // so the timeline still stores/indexes all notes while the instrument
        // remains dormant during the measured window.
        let is_active = i < active_tracks;
        let start_offset_ticks = if is_active { 0 } else { 4 * BAR_TICKS };
        let span = song_ticks.saturating_sub(start_offset_ticks).max(PPQ);
        let step = (span / (notes_per_track as u32).max(1)).max(120);

        for n in 0..notes_per_track {
            let at = start_offset_ticks + (n as u32) * step;
            if at >= song_ticks {
                break;
            }
            let len = (step * 3 / 4).clamp(120, 960);
            let key = if i % 4 == 2 {
                // Drum kit MIDI pitches
                match n % 4 {
                    0 => 36,
                    1 => 42,
                    2 => 38,
                    _ => 42,
                }
            } else {
                36 + ((i * 5 + n * 7) % 48) as u32
            };
            let vel = 72 + ((i + n * 3) % 40) as u32;
            let _ = writeln!(
                song,
                "node {midi_id}.n{n} note of=\"{midi_id}\" at={at} len={len} key={key} vel={vel}"
            );
            total_notes += 1;
        }
        let _ = writeln!(
            song,
            "node {clip_id} clip track=\"{tid}\" source=\"{midi_id}\" at=0 len={song_ticks} start=0"
        );
    }

    // Automation lanes: linear sweeps targeting track gains and synth cutoffs.
    let automation_lanes = requested_lanes.min(tracks);
    for l in 0..automation_lanes {
        let tid = format!("t{l}");
        let mut pts = String::new();
        for p in 0..16u32 {
            if p > 0 {
                pts.push(' ');
            }
            let tick = p * (BAR_TICKS / 2);
            let val = if l % 2 == 0 {
                // Track gain lane in dB (-18 dB .. -3 dB)
                -18.0 + ((p % 4) as f32) * 5.0
            } else {
                // Track pan lane (-0.8 .. +0.8)
                -0.8 + ((p % 5) as f32) * 0.4
            };
            let _ = write!(pts, "{tick}:{val:.2}");
        }
        let target = if l % 2 == 0 { "gain" } else { "pan" };
        let _ = writeln!(
            song,
            "node auto_{l} automation track=\"{tid}\" target=\"{target}\" state=\"Play\" interp=\"Linear\" points=\"{pts}\""
        );
    }

    // Mix topology: balanced binary tree (depth log2 N) or linear chain (depth N).
    let mut mix_idx = 0usize;
    let master_out_node = match topology {
        Topology::Tree => {
            let mut layer = mix_inputs;
            while layer.len() > 1 {
                let mut next = Vec::with_capacity(layer.len().div_ceil(2));
                let mut iter = layer.into_iter();
                while let Some(a) = iter.next() {
                    if let Some(b) = iter.next() {
                        let mid = format!("mx{mix_idx}");
                        mix_idx += 1;
                        let _ = writeln!(patch, "node {mid} audio.mix");
                        let _ = writeln!(patch, "wire {a}.audio -> {mid}.a");
                        let _ = writeln!(patch, "wire {b}.audio -> {mid}.b");
                        next.push(mid);
                    } else {
                        next.push(a);
                    }
                }
                layer = next;
            }
            layer.pop().unwrap()
        }
        Topology::Chain => {
            let mut prev = mix_inputs[0].clone();
            for cur in mix_inputs.iter().skip(1) {
                let mid = format!("mx{mix_idx}");
                mix_idx += 1;
                let _ = writeln!(patch, "node {mid} audio.mix");
                let _ = writeln!(patch, "wire {prev}.audio -> {mid}.a");
                let _ = writeln!(patch, "wire {cur}.audio -> {mid}.b");
                prev = mid;
            }
            prev
        }
    };

    let _ = writeln!(patch, "node out audio.out");
    let _ = writeln!(patch, "wire {master_out_node}.audio -> out.audio");

    SyntheticSet {
        patch_text: patch,
        song_text: song,
        master_out_node,
        total_notes,
        active_tracks,
        automation_lanes,
        first_track_midi: "m0".to_string(),
    }
}

// ---- Statistics helpers ----

fn percentile(sorted: &[f64], p: f64) -> f64 {
    if sorted.is_empty() {
        return 0.0;
    }
    let idx = ((sorted.len() as f64 - 1.0) * p).round() as usize;
    sorted[idx.min(sorted.len() - 1)]
}

fn round2(v: f64) -> f64 {
    (v * 100.0).round() / 100.0
}

fn summarize_callbacks(
    frames: usize,
    samples_us: &mut [f64],
    minflt: i64,
    allocs: u64,
    peak_abs: f32,
    non_finite: u64,
) -> Value {
    samples_us.sort_by(f64::total_cmp);
    let n = samples_us.len().max(1);
    let mean = samples_us.iter().sum::<f64>() / n as f64;
    let p50 = percentile(samples_us, 0.50);
    let p95 = percentile(samples_us, 0.95);
    let p99 = percentile(samples_us, 0.99);
    let p999 = percentile(samples_us, 0.999);
    let max = samples_us.last().copied().unwrap_or(0.0);
    let budget_us = frames as f64 / f64::from(SAMPLE_RATE) * 1e6;
    let over = samples_us.iter().filter(|&&x| x > budget_us).count();
    let xrun_rate_pct = over as f64 / n as f64 * 100.0;
    json!({
        "frames": frames,
        "budget_us": round2(budget_us),
        "samples": samples_us.len(),
        "p50_us": round2(p50),
        "p95_us": round2(p95),
        "p99_us": round2(p99),
        "p999_us": round2(p999),
        "max_us": round2(max),
        "mean_us": round2(mean),
        "budget_pct_mean": round2(mean / budget_us * 100.0),
        "budget_pct_p99": round2(p99 / budget_us * 100.0),
        "over_budget": over,
        "xrun_rate_pct": round2(xrun_rate_pct),
        "minflt": minflt,
        "audio_thread_allocs": allocs,
        "peak_abs": round2(f64::from(peak_abs)),
        "non_finite_samples": non_finite,
    })
}

fn parse_cost_hotspots(lines: &[String]) -> Vec<Value> {
    let mut out = Vec::new();
    for line in lines {
        let Some(rest) = line.strip_prefix("cost of ") else {
            continue;
        };
        let parts: Vec<&str> = rest.split_whitespace().collect();
        if parts.len() < 4 {
            continue;
        }
        let kind = parts[0];
        let nodes = parts[1]
            .strip_prefix("nodes=")
            .and_then(|s| s.parse::<usize>().ok())
            .unwrap_or(0);
        let share_pct = parts[2]
            .strip_prefix("share=")
            .and_then(|s| s.strip_suffix('%'))
            .and_then(|s| s.parse::<f64>().ok())
            .unwrap_or(0.0);
        let longest_ms = parts[3]
            .strip_prefix("longest_ms=")
            .and_then(|s| s.parse::<f64>().ok())
            .unwrap_or(0.0);
        out.push(json!({
            "kind": kind,
            "nodes": nodes,
            "share_pct": round2(share_pct),
            "longest_ms": (longest_ms * 1000.0).round() / 1000.0,
        }));
    }
    out.truncate(10);
    out
}

fn run_scenario(tracks: usize, cfg: &Config, library: &Library, specs: &oj_core::Kinds) -> Value {
    let set = generate_set(
        tracks,
        cfg.notes_per_track,
        cfg.active_ratio,
        cfg.automation_lanes,
        cfg.topology,
    );

    if let Some(dir) = &cfg.write_dir {
        std::fs::create_dir_all(dir).expect("create write-dir");
        std::fs::write(dir.join(format!("bench_{tracks}.oj")), &set.patch_text)
            .expect("write patch");
        std::fs::write(dir.join(format!("bench_{tracks}.oj.song")), &set.song_text)
            .expect("write song");
    }

    // ---- 1. Load, parse, compile, song build, player init ----
    let t_load = Instant::now();
    let t0 = Instant::now();
    let patch = Patch::parse_with(&set.patch_text, specs).expect("parse synthetic patch");
    let patch_parse_ms = t0.elapsed().as_secs_f64() * 1e3;

    let t0 = Instant::now();
    let program = compile(&patch, specs).expect("compile synthetic patch");
    let patch_compile_ms = t0.elapsed().as_secs_f64() * 1e3;
    let program_steps = program.steps.len();
    let program_streams = program.streams;
    let patch_nodes = patch.nodes.len();

    let t0 = Instant::now();
    let mut song_patch = Patch::parse(&set.song_text).expect("parse synthetic song");
    let song_parse_ms = t0.elapsed().as_secs_f64() * 1e3;

    let t0 = Instant::now();
    oj::timeline::check(&song_patch).expect("check synthetic song");
    let song_check_ms = t0.elapsed().as_secs_f64() * 1e3;

    let t0 = Instant::now();
    let song = Song::from_patch(&song_patch);
    let song_from_patch_ms = t0.elapsed().as_secs_f64() * 1e3;

    let t0 = Instant::now();
    let mut sandbox = Sandbox::new(BLOCK).expect("sandbox");
    sandbox.live = true;
    sandbox.set_song(song);
    let mut player =
        Player::with_sandbox(program, library, SAMPLE_RATE, sandbox).expect("player init");
    let player_init_ms = t0.elapsed().as_secs_f64() * 1e3;

    let t0 = Instant::now();
    player.prime();
    player.warm_audio(usize::MAX);
    let prime_warm_ms = t0.elapsed().as_secs_f64() * 1e3;
    let total_load_ms = t_load.elapsed().as_secs_f64() * 1e3;

    // Start transport & warm up steady state
    player
        .sandbox
        .transports
        .ask("transport", Command::Play)
        .expect("transport play");
    for _ in 0..cfg.warmup_blocks {
        player.advance(BLOCK, &mut |_, _| {});
        player.sandbox.output.clear();
    }

    // ---- 2. Audio callback latency & zero-alloc verification (64, 128, 256 frames) ----
    let mut block_results = Vec::new();
    for callback_frames in [64usize, 128, 256] {
        let chunks = callback_frames / BLOCK;
        let iters = (cfg.blocks / chunks).max(32);
        let mut samples_us = Vec::with_capacity(iters);
        let mut peak_abs: f32 = 0.0;
        let mut non_finite: u64 = 0;

        let f_before = oj_wire::held_up()[0];
        let mut total_allocs = 0u64;
        for _ in 0..iters {
            let (elapsed_us, allocs) = measure_allocs(|| {
                let b0 = Instant::now();
                for _ in 0..chunks {
                    player.advance(BLOCK, &mut |_, _| {});
                    for &s in &player.sandbox.output {
                        if !s.is_finite() {
                            non_finite += 1;
                        } else {
                            peak_abs = peak_abs.max(s.abs());
                        }
                    }
                    player.sandbox.output.clear();
                }
                b0.elapsed().as_secs_f64() * 1e6
            });
            total_allocs += allocs;
            samples_us.push(elapsed_us);
        }
        let minflt = oj_wire::held_up()[0] - f_before;
        block_results.push(summarize_callbacks(
            callback_frames,
            &mut samples_us,
            minflt,
            total_allocs,
            peak_abs,
            non_finite,
        ));
    }

    // ---- 3. Per-kind CPU hotspot attribution via oj::cost::Costs ----
    let cards: HashMap<&str, &str> = patch
        .nodes
        .iter()
        .map(|node| (node.id.as_str(), node.kind.as_str()))
        .collect();
    let mut costs = Costs::new(player.engine().program(), &cards);
    player.sandbox.costs = Some(Box::new(costs));
    for _ in 0..64 {
        if let Some(c) = player.sandbox.costs.as_mut() {
            c.begin();
        }
        player.advance(BLOCK, &mut |_, _| {});
        player.sandbox.output.clear();
        if let Some(c) = player.sandbox.costs.as_mut() {
            c.end(BLOCK, SAMPLE_RATE);
        }
    }
    costs = *player.sandbox.costs.take().unwrap();
    let hotspots = parse_cost_hotspots(&costs.lines());

    // ---- 4. Incremental patch edits (param tweak + add node hot-swap) ----
    // 4a. Single parameter change (`set g0.gain 0.75`)
    let mut param_patch = patch.clone();
    param_patch
        .apply(&Op::parse("set g0.gain 0.75").unwrap().unwrap())
        .expect("apply param op");
    let t0 = Instant::now();
    let param_prog = compile(&param_patch, specs).expect("compile param edit");
    let param_compile_ms = t0.elapsed().as_secs_f64() * 1e3;
    let looker = player.sandbox.looker.clone();
    let t0 = Instant::now();
    let param_looked = looker.look(&param_prog, library);
    let param_look_ms = t0.elapsed().as_secs_f64() * 1e3;
    let store_path = std::env::temp_dir().join(format!("oj-bench-core-{}.oj", std::process::id()));
    let mut store = oj::blobs::Store::beside(&store_path);
    let t0 = Instant::now();
    player
        .swap_stocked_within(param_prog, library, &param_looked, &mut store, 1 << 20)
        .expect("param swap");
    let param_swap_ms = t0.elapsed().as_secs_f64() * 1e3;

    // 4b. Structural add: add a new pluck voice wired into out
    let extra = format!(
        "\nnode extra_pluck audio.pluck level=0.4\n\
         node extra_mix audio.mix\n\
         wire {}.audio -> extra_mix.a\n\
         wire extra_pluck.audio -> extra_mix.b\n\
         wire extra_mix.audio -> out.audio\n",
        set.master_out_node
    );
    let old_wire = format!("wire {}.audio -> out.audio", set.master_out_node);
    let edited_text = set.patch_text.replace(&old_wire, "") + &extra;
    let edited_patch = Patch::parse_with(&edited_text, specs).expect("parse edited patch");
    let t0 = Instant::now();
    let edited_prog = compile(&edited_patch, specs).expect("compile add-node edit");
    let add_compile_ms = t0.elapsed().as_secs_f64() * 1e3;
    let t0 = Instant::now();
    let edited_looked = looker.look(&edited_prog, library);
    let add_look_ms = t0.elapsed().as_secs_f64() * 1e3;
    let f_swap_before = oj_wire::held_up()[0];
    let t0 = Instant::now();
    player
        .swap_stocked_within(edited_prog, library, &edited_looked, &mut store, 1 << 20)
        .expect("add-node swap");
    let add_swap_ms = t0.elapsed().as_secs_f64() * 1e3;
    let add_swap_minflt = oj_wire::held_up()[0] - f_swap_before;
    while !player.warm_audio(128 << 10) {}

    let mut post_swap = Vec::with_capacity(64);
    for _ in 0..64 {
        let b0 = Instant::now();
        player.advance(BLOCK, &mut |_, _| {});
        player.sandbox.output.clear();
        post_swap.push(b0.elapsed().as_secs_f64() * 1e6);
    }
    post_swap.sort_by(f64::total_cmp);
    let post_swap_p99_us = percentile(&post_swap, 0.99);

    // ---- 5. Incremental song timeline edits (1 note & 50 notes) ----
    let one_op = vec![Op::parse(&format!(
        "node {}.bench_one note of=\"{}\" at=480 len=240 key=64 vel=90",
        set.first_track_midi, set.first_track_midi
    ))
    .unwrap()
    .unwrap()];
    let t_one = Instant::now();
    let changed_one = oj_timeline::host::change_known(&mut song_patch, &one_op, true).unwrap();
    let mut playing = player.sandbox.song().clone();
    if let Some((before, after)) = &changed_one.touched {
        playing.update(&song_patch, before, after);
    }
    player.sandbox.set_song(playing);
    let single_note_total_ms = t_one.elapsed().as_secs_f64() * 1e3;

    let batch_ops: Vec<Op> = (0..50)
        .map(|k| {
            Op::parse(&format!(
                "node {}.bench_b{k} note of=\"{}\" at={} len=240 key={} vel=84",
                set.first_track_midi,
                set.first_track_midi,
                k * 240,
                55 + (k % 18)
            ))
            .unwrap()
            .unwrap()
        })
        .collect();
    let t_batch = Instant::now();
    let t0 = Instant::now();
    let changed_batch = oj_timeline::host::change_known(&mut song_patch, &batch_ops, true).unwrap();
    let batch_change_ms = t0.elapsed().as_secs_f64() * 1e3;
    let t0 = Instant::now();
    let mut playing = player.sandbox.song().clone();
    let batch_clone_ms = t0.elapsed().as_secs_f64() * 1e3;
    let t0 = Instant::now();
    if let Some((before, after)) = &changed_batch.touched {
        playing.update(&song_patch, before, after);
    }
    let batch_update_ms = t0.elapsed().as_secs_f64() * 1e3;
    let t0 = Instant::now();
    player.sandbox.set_song(playing);
    let batch_set_ms = t0.elapsed().as_secs_f64() * 1e3;
    let batch_total_ms = t_batch.elapsed().as_secs_f64() * 1e3;

    // ---- 6. Offline render throughput (x realtime) ----
    let render_frames = (cfg.render_seconds * f64::from(SAMPLE_RATE)).round() as usize;
    let render_blocks = render_frames.div_ceil(BLOCK);
    let channels = player.sandbox.channels.max(1);
    let mut pcm = Vec::with_capacity(render_blocks * BLOCK * channels);
    let t_render = Instant::now();
    for _ in 0..render_blocks {
        player.advance(BLOCK, &mut |_, _| {});
        pcm.extend_from_slice(&player.sandbox.output);
        player.sandbox.output.clear();
    }
    let wav = oj::wav::bytes(&pcm, channels as u16, SAMPLE_RATE).expect("encode wav");
    let render_wall_ms = t_render.elapsed().as_secs_f64() * 1e3;
    let actual_seconds = (render_blocks * BLOCK) as f64 / f64::from(SAMPLE_RATE);
    let realtime_x = (actual_seconds * 1e3) / render_wall_ms.max(0.001);

    // ---- 7. Memory footprint ----
    let (rss_mib, hwm_mib) = read_memory_mib();

    json!({
        "tracks": tracks,
        "active_tracks": set.active_tracks,
        "notes_per_track": cfg.notes_per_track,
        "total_notes": set.total_notes,
        "automation_lanes": set.automation_lanes,
        "topology": cfg.topology.as_str(),
        "load": {
            "patch_nodes": patch_nodes,
            "program_steps": program_steps,
            "program_streams": program_streams,
            "patch_parse_ms": round2(patch_parse_ms),
            "patch_compile_ms": round2(patch_compile_ms),
            "song_parse_ms": round2(song_parse_ms),
            "song_check_ms": round2(song_check_ms),
            "song_from_patch_ms": round2(song_from_patch_ms),
            "player_init_ms": round2(player_init_ms),
            "prime_warm_ms": round2(prime_warm_ms),
            "total_ms": round2(total_load_ms),
        },
        "blocks": block_results,
        "hotspots": hotspots,
        "hot_swap": {
            "param_compile_ms": round2(param_compile_ms),
            "param_look_ms": round2(param_look_ms),
            "param_swap_ms": round2(param_swap_ms),
            "add_node_compile_ms": round2(add_compile_ms),
            "add_node_look_ms": round2(add_look_ms),
            "add_node_swap_ms": round2(add_swap_ms),
            "add_node_swap_minflt": add_swap_minflt,
            "post_swap_64_p99_us": round2(post_swap_p99_us),
        },
        "song_edits": {
            "single_note_total_ms": round2(single_note_total_ms),
            "batch_50_change_known_ms": round2(batch_change_ms),
            "batch_50_song_clone_ms": round2(batch_clone_ms),
            "batch_50_song_update_ms": round2(batch_update_ms),
            "batch_50_set_song_ms": round2(batch_set_ms),
            "batch_50_total_ms": round2(batch_total_ms),
        },
        "offline_render": {
            "audio_seconds": round2(actual_seconds),
            "wall_ms": round2(render_wall_ms),
            "realtime_x": round2(realtime_x),
            "wav_bytes": wav.len(),
        },
        "memory": {
            "rss_mib": rss_mib,
            "hwm_mib": hwm_mib,
        }
    })
}

fn print_markdown_summary(report: &Value) {
    println!("# OpenJammer Core Benchmark Scorecard");
    println!();
    println!(
        "| Tracks (Active) | Notes | Steps | Load (ms) | 128f p50 / p99 (us) | 128f Budget % | 128f Xruns | Allocs | Hot-Swap (ms) | Song 50-op (ms) | Render (x RT) | RSS (MiB) |"
    );
    println!("|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|");
    if let Some(scenarios) = report["scenarios"].as_array() {
        for s in scenarios {
            let tracks = s["tracks"].as_u64().unwrap_or(0);
            let active = s["active_tracks"].as_u64().unwrap_or(0);
            let notes = s["total_notes"].as_u64().unwrap_or(0);
            let steps = s["load"]["program_steps"].as_u64().unwrap_or(0);
            let load_ms = s["load"]["total_ms"].as_f64().unwrap_or(0.0);
            let b128 = s["blocks"]
                .as_array()
                .and_then(|arr| arr.iter().find(|b| b["frames"] == 128))
                .unwrap_or(&Value::Null);
            let p50 = b128["p50_us"].as_f64().unwrap_or(0.0);
            let p99 = b128["p99_us"].as_f64().unwrap_or(0.0);
            let pct = b128["budget_pct_mean"].as_f64().unwrap_or(0.0);
            let xruns = b128["over_budget"].as_u64().unwrap_or(0);
            let allocs = b128["audio_thread_allocs"].as_u64().unwrap_or(0);
            let swap_ms = s["hot_swap"]["add_node_swap_ms"].as_f64().unwrap_or(0.0);
            let song_ms = s["song_edits"]["batch_50_total_ms"].as_f64().unwrap_or(0.0);
            let rt_x = s["offline_render"]["realtime_x"].as_f64().unwrap_or(0.0);
            let rss = s["memory"]["rss_mib"].as_f64().unwrap_or(0.0);
            println!(
                "| {tracks} ({active}) | {notes} | {steps} | {load_ms:.1} | {p50:.0} / {p99:.0} | {pct:.1}% | {xruns} | {allocs} | {swap_ms:.2} | {song_ms:.2} | {rt_x:.2}x | {rss:.1} |"
            );
        }
    }
}

fn main() {
    let cfg = parse_args();

    let t0 = Instant::now();
    let library = Library::discover(&kinds::roots(None, &[]));
    let discover_ms = t0.elapsed().as_secs_f64() * 1e3;
    let t0 = Instant::now();
    let specs = library.specs();
    let specs_ms = t0.elapsed().as_secs_f64() * 1e3;

    let mut scenarios = Vec::with_capacity(cfg.tracks.len());
    for &tracks in &cfg.tracks {
        eprintln!(
            "[bench_core] running tracks={tracks} active_ratio={:.2} notes/track={} lanes={} topology={} ...",
            cfg.active_ratio,
            cfg.notes_per_track,
            cfg.automation_lanes,
            cfg.topology.as_str()
        );
        scenarios.push(run_scenario(tracks, &cfg, &library, &specs));
    }

    let report = json!({
        "schema": "openjammer.perf.core.v1",
        "sample_rate": SAMPLE_RATE,
        "engine_block_frames": BLOCK,
        "library_discover_ms": round2(discover_ms),
        "library_specs_ms": round2(specs_ms),
        "config": {
            "tracks": cfg.tracks,
            "notes_per_track": cfg.notes_per_track,
            "active_ratio": cfg.active_ratio,
            "automation_lanes": cfg.automation_lanes,
            "blocks": cfg.blocks,
            "render_seconds": cfg.render_seconds,
            "topology": cfg.topology.as_str(),
        },
        "scenarios": scenarios,
    });

    if let Some(path) = &cfg.json_out {
        if let Some(parent) = path.parent()
            && !parent.as_os_str().is_empty()
        {
            std::fs::create_dir_all(parent).expect("create json parent dir");
        }
        std::fs::write(
            path,
            format!("{}\n", serde_json::to_string_pretty(&report).unwrap()),
        )
        .expect("write json report");
        eprintln!("[bench_core] wrote JSON scorecard to {}", path.display());
    }

    print_markdown_summary(&report);
}
