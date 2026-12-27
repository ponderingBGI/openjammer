//! Isolated per-kind silent-vs-active DSP profiler and timeline sub-phase profiler
//! for OpenJammer core.
//!
//! Designed for `@engine-perf` and `@engine-perf-dsp` to pinpoint:
//! 1. Exact per-node nanoseconds (silent vs active) for each shipped DSP kind
//!    running inside the real Wasmtime sandbox (`audio.synth`, `audio.poly`,
//!    `audio.drums`, `audio.pluck`, `audio.organ`, `audio.string`, `audio.gain`,
//!    `audio.pan`, `audio.mix`, `audio.filter`, `audio.reverb`, `audio.lowpass`),
//!    plus projected % of realtime budget at 1,000 instances and zero-alloc check.
//! 2. Sub-phase breakdown of huge timeline parsing, checking, building, and
//!    incremental 50-note edits (`Patch::apply_all` vs `change_known` vs
//!    `Song::clone` vs `Song::update`).
//!
//! Usage:
//!   cargo run --release -p oj --example profile_core -- \
//!     [--nodes 200] [--blocks 200] [--tracks 100,500,1000] [--json out.json]

use oj::kinds::{self, Library};
use oj::sandbox::Sandbox;
use oj::BLOCK;
use oj_core::{compile, Engine, Op, Patch};
use oj_timeline::Song;
use serde_json::{json, Value};
use std::alloc::{GlobalAlloc, Layout, System};
use std::cell::Cell;
use std::fmt::Write as _;
use std::path::PathBuf;
use std::time::Instant;

const SAMPLE_RATE: f32 = 48_000.0;
const BLOCK_BUDGET_US: f64 = BLOCK as f64 / 48_000.0 * 1e6;

// ---- Thread-local allocation counter ----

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

// SAFETY: forwards directly to `System`.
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

// ---- CLI ----

struct Config {
    nodes: usize,
    blocks: usize,
    tracks: Vec<usize>,
    notes_per_track: usize,
    json_out: Option<PathBuf>,
}

impl Default for Config {
    fn default() -> Self {
        Self {
            nodes: 200,
            blocks: 200,
            tracks: vec![100, 500, 1000],
            notes_per_track: 100,
            json_out: None,
        }
    }
}

fn parse_args() -> Config {
    let mut cfg = Config::default();
    let mut args = std::env::args().skip(1);
    while let Some(arg) = args.next() {
        match arg.as_str() {
            "--quick" => {
                cfg.nodes = 100;
                cfg.blocks = 100;
                cfg.tracks = vec![100, 500];
            }
            "--nodes" => {
                cfg.nodes = args
                    .next()
                    .expect("--nodes requires an integer")
                    .parse()
                    .expect("invalid --nodes");
            }
            "--blocks" => {
                cfg.blocks = args
                    .next()
                    .expect("--blocks requires an integer")
                    .parse()
                    .expect("invalid --blocks");
            }
            "--tracks" => {
                cfg.tracks = args
                    .next()
                    .expect("--tracks requires comma-separated ints")
                    .split(',')
                    .filter(|s| !s.is_empty())
                    .map(|s| s.parse().expect("invalid track count"))
                    .collect();
            }
            "--notes-per-track" => {
                cfg.notes_per_track = args
                    .next()
                    .expect("--notes-per-track requires an integer")
                    .parse()
                    .expect("invalid --notes-per-track");
            }
            "--json" => {
                cfg.json_out = Some(PathBuf::from(args.next().expect("--json requires a path")));
            }
            "--help" | "-h" => {
                eprintln!(
                    "Usage: profile_core [--quick] [--nodes 200] [--blocks 200] \
                     [--tracks 100,500,1000] [--notes-per-track 100] [--json out.json]"
                );
                std::process::exit(0);
            }
            other => panic!("unknown argument: {other}"),
        }
    }
    assert!(cfg.nodes > 0, "--nodes must be > 0");
    assert!(cfg.blocks > 0, "--blocks must be > 0");
    assert!(
        !cfg.tracks.is_empty() && cfg.tracks.iter().all(|&t| t > 0),
        "--tracks must contain positive integers"
    );
    assert!(cfg.notes_per_track > 0, "--notes-per-track must be > 0");
    cfg
}

fn round2(v: f64) -> f64 {
    (v * 100.0).round() / 100.0
}

fn percentile(sorted: &[f64], p: f64) -> f64 {
    if sorted.is_empty() {
        return 0.0;
    }
    let idx = ((sorted.len() as f64 - 1.0) * p).round() as usize;
    sorted[idx.min(sorted.len() - 1)]
}

struct KindCase {
    label: &'static str,
    kind: &'static str,
    params: &'static str,
    is_instrument: bool,
    is_drums: bool,
    is_mix: bool,
}

const CASES: &[KindCase] = &[
    KindCase {
        label: "audio.synth (u1)",
        kind: "audio.synth",
        params: "level=0.25 cutoff=1800 unison=1",
        is_instrument: true,
        is_drums: false,
        is_mix: false,
    },
    KindCase {
        label: "audio.synth (u4)",
        kind: "audio.synth",
        params: "level=0.25 cutoff=1800 unison=4",
        is_instrument: true,
        is_drums: false,
        is_mix: false,
    },
    KindCase {
        label: "audio.poly",
        kind: "audio.poly",
        params: "level=0.25 attack=0.005 release=0.2",
        is_instrument: true,
        is_drums: false,
        is_mix: false,
    },
    KindCase {
        label: "audio.drums",
        kind: "audio.drums",
        params: "level=0.5",
        is_instrument: true,
        is_drums: true,
        is_mix: false,
    },
    KindCase {
        label: "audio.pluck",
        kind: "audio.pluck",
        params: "level=0.35 decay=0.4",
        is_instrument: true,
        is_drums: false,
        is_mix: false,
    },
    KindCase {
        label: "audio.organ",
        kind: "audio.organ",
        params: "level=0.3",
        is_instrument: true,
        is_drums: false,
        is_mix: false,
    },
    KindCase {
        label: "audio.string",
        kind: "audio.string",
        params: "level=0.3",
        is_instrument: true,
        is_drums: false,
        is_mix: false,
    },
    KindCase {
        label: "audio.gain (unity)",
        kind: "audio.gain",
        params: "gain=1",
        is_instrument: false,
        is_drums: false,
        is_mix: false,
    },
    KindCase {
        label: "audio.gain (0.7)",
        kind: "audio.gain",
        params: "gain=0.7 glide=0.01",
        is_instrument: false,
        is_drums: false,
        is_mix: false,
    },
    KindCase {
        label: "audio.pan (center)",
        kind: "audio.pan",
        params: "pan=0",
        is_instrument: false,
        is_drums: false,
        is_mix: false,
    },
    KindCase {
        label: "audio.pan (0.4)",
        kind: "audio.pan",
        params: "pan=0.4",
        is_instrument: false,
        is_drums: false,
        is_mix: false,
    },
    KindCase {
        label: "audio.mix",
        kind: "audio.mix",
        params: "",
        is_instrument: false,
        is_drums: false,
        is_mix: true,
    },
    KindCase {
        label: "audio.lowpass",
        kind: "audio.lowpass",
        params: "cutoff=1200",
        is_instrument: false,
        is_drums: false,
        is_mix: false,
    },
    KindCase {
        label: "audio.filter",
        kind: "audio.filter",
        params: "cutoff=1200 resonance=1.2",
        is_instrument: false,
        is_drums: false,
        is_mix: false,
    },
    KindCase {
        label: "audio.reverb",
        kind: "audio.reverb",
        params: "size=0.6 mix=0.3",
        is_instrument: false,
        is_drums: false,
        is_mix: false,
    },
];

fn build_kind_patch(case: &KindCase, nodes: usize, active: bool) -> String {
    let mut text = String::with_capacity(nodes * 96);
    if case.is_instrument {
        if active {
            let _ = writeln!(text, "node beat ctl.pulse rate=12");
            if case.is_drums {
                let _ = writeln!(
                    text,
                    "node steps note.steps s1=36 s2=42 s3=38 s4=42 s5=36 s6=36 s7=38 s8=42 velocity=0.8"
                );
            } else {
                let _ = writeln!(
                    text,
                    "node steps note.steps s1=60 s2=64 s3=67 s4=72 s5=67 s6=64 s7=60 s8=62 velocity=0.8"
                );
            }
            let _ = writeln!(text, "wire beat.tick -> steps.step");
        }
        for i in 0..nodes {
            let _ = writeln!(text, "node k{i} {} {}", case.kind, case.params);
            if active {
                let _ = writeln!(text, "wire steps.notes -> k{i}.notes");
            }
        }
    } else {
        if active {
            let _ = writeln!(text, "node src audio.sine freq=220 level=0.25");
            if case.is_mix {
                let _ = writeln!(text, "node src2 audio.sine freq=330 level=0.25");
            }
        }
        for i in 0..nodes {
            let _ = writeln!(text, "node k{i} {} {}", case.kind, case.params);
            if active {
                if case.is_mix {
                    let _ = writeln!(text, "wire src.audio -> k{i}.a");
                    let _ = writeln!(text, "wire src2.audio -> k{i}.b");
                } else {
                    let _ = writeln!(text, "wire src.audio -> k{i}.audio");
                }
            }
        }
    }
    // Tap the last node into audio.out so the graph has an output sink and we can
    // verify non-silent audio on active runs.
    let _ = writeln!(text, "node out audio.out");
    let _ = writeln!(text, "wire k{}.audio -> out.audio", nodes - 1);
    text
}

struct KindMeasure {
    p50_ns_per_node: f64,
    p99_ns_per_node: f64,
    projected_1k_rt_pct: f64,
    allocs: u64,
    peak_abs: f32,
}

fn measure_kind(
    case: &KindCase,
    nodes: usize,
    blocks: usize,
    active: bool,
    library: &Library,
    specs: &oj_core::Kinds,
) -> KindMeasure {
    let text = build_kind_patch(case, nodes, active);
    let patch = Patch::parse_with(&text, specs).expect("parse kind bench patch");
    let program = compile(&patch, specs).expect("compile kind bench patch");
    assert!(
        program.steps.len() >= nodes,
        "expected >= {nodes} steps for {}, got {}",
        case.label,
        program.steps.len()
    );
    let mut sandbox = Sandbox::new(BLOCK).expect("sandbox");
    sandbox.prepare(&program, library).expect("prepare sandbox");
    let mut engine = Engine::new(program, SAMPLE_RATE, BLOCK);

    // Warm up voices / Wasmtime JIT / pages
    for _ in 0..120 {
        engine.block(&mut sandbox, BLOCK);
        sandbox.output.clear();
    }

    let mut times_us = Vec::with_capacity(blocks);
    let mut total_allocs = 0u64;
    let mut peak_abs: f32 = 0.0;
    for _ in 0..blocks {
        let (us, allocs) = measure_allocs(|| {
            let t0 = Instant::now();
            engine.block(&mut sandbox, BLOCK);
            let elapsed = t0.elapsed().as_secs_f64() * 1e6;
            for &s in &sandbox.output {
                peak_abs = peak_abs.max(s.abs());
            }
            sandbox.output.clear();
            elapsed
        });
        total_allocs += allocs;
        times_us.push(us);
    }
    times_us.sort_by(f64::total_cmp);
    let p50_us = percentile(&times_us, 0.50);
    let p99_us = percentile(&times_us, 0.99);
    let p50_ns_per_node = p50_us * 1000.0 / nodes as f64;
    let p99_ns_per_node = p99_us * 1000.0 / nodes as f64;
    // Projected % of 64-frame 48kHz budget (1,333.33 us) for 1,000 instances
    let projected_1k_rt_pct = (p50_ns_per_node / 1000.0) * 1000.0 / BLOCK_BUDGET_US * 100.0;
    KindMeasure {
        p50_ns_per_node: round2(p50_ns_per_node),
        p99_ns_per_node: round2(p99_ns_per_node),
        projected_1k_rt_pct: round2(projected_1k_rt_pct),
        allocs: total_allocs,
        peak_abs: (peak_abs * 1000.0).round() / 1000.0,
    }
}

fn generate_song_text(tracks: usize, notes_per_track: usize) -> String {
    let song_ticks = ((notes_per_track / 4).max(8) as u32) * 3840;
    let mut song = String::with_capacity(tracks * notes_per_track * 60 + tracks * 128);
    let _ = writeln!(song, "node song song name=\"Prof_{tracks}\" ppq=960");
    for i in 0..tracks {
        let _ = writeln!(song, "node t{i} track name=\"T{i}\" order={i}");
        let _ = writeln!(song, "node m{i} midi name=\"M{i}\" len={song_ticks}");
        for n in 0..notes_per_track {
            let at = (n as u32) * 240;
            let _ = writeln!(
                song,
                "node m{i}.n{n} note of=\"m{i}\" at={at} len=180 key={} vel=85",
                48 + (i + n) % 36
            );
        }
        let _ = writeln!(
            song,
            "node c{i} clip track=\"t{i}\" source=\"m{i}\" at=0 len={song_ticks} start=0"
        );
    }
    song
}

fn profile_timeline_phases(tracks: usize, notes_per_track: usize) -> Value {
    let text = generate_song_text(tracks, notes_per_track);

    let t0 = Instant::now();
    let patch_base = Patch::parse(&text).expect("parse song");
    let parse_ms = t0.elapsed().as_secs_f64() * 1e3;

    let t0 = Instant::now();
    oj::timeline::check(&patch_base).expect("check song");
    let check_ms = t0.elapsed().as_secs_f64() * 1e3;

    let t0 = Instant::now();
    let song_base = Song::from_patch(&patch_base);
    let from_patch_ms = t0.elapsed().as_secs_f64() * 1e3;

    let batch_ops: Vec<Op> = (0..50)
        .map(|k| {
            Op::parse(&format!(
                "node m0.prof_{k} note of=\"m0\" at={} len=180 key={} vel=90",
                k * 240,
                60 + (k % 12)
            ))
            .unwrap()
            .unwrap()
        })
        .collect();

    // Measure raw Patch::apply_all without timeline validation
    let mut patch_apply_only = patch_base.clone();
    let t0 = Instant::now();
    patch_apply_only.apply_all(&batch_ops).expect("apply_all");
    let raw_apply_50_ms = t0.elapsed().as_secs_f64() * 1e3;

    // Measure full change_known (apply + validation)
    let mut patch_checked = patch_base;
    let t0 = Instant::now();
    let changed = oj_timeline::host::change_known(&mut patch_checked, &batch_ops, true)
        .expect("change_known");
    let change_known_50_ms = t0.elapsed().as_secs_f64() * 1e3;

    let t0 = Instant::now();
    let mut song_cloned = song_base.clone();
    let song_clone_ms = t0.elapsed().as_secs_f64() * 1e3;

    let t0 = Instant::now();
    if let Some((before, after)) = &changed.touched {
        song_cloned.update(&patch_checked, before, after);
    }
    let song_update_50_ms = t0.elapsed().as_secs_f64() * 1e3;

    json!({
        "tracks": tracks,
        "total_notes": tracks * notes_per_track,
        "parse_ms": round2(parse_ms),
        "check_ms": round2(check_ms),
        "from_patch_ms": round2(from_patch_ms),
        "raw_apply_50_ms": round2(raw_apply_50_ms),
        "change_known_50_ms": round2(change_known_50_ms),
        "validation_overhead_50_ms": round2((change_known_50_ms - raw_apply_50_ms).max(0.0)),
        "song_clone_ms": round2(song_clone_ms),
        "song_update_50_ms": round2(song_update_50_ms),
    })
}

fn main() {
    let cfg = parse_args();
    let library = Library::discover(&kinds::roots(None, &[]));
    let specs = library.specs();

    let mut kind_rows = Vec::with_capacity(CASES.len());
    let mut metrics = Vec::new();

    for case in CASES {
        if !specs.contains_key(case.kind) {
            eprintln!("[profile_core] skipping missing kind {}", case.kind);
            continue;
        }
        eprintln!(
            "[profile_core] profiling {} (N={}) ...",
            case.label, cfg.nodes
        );
        let silent = measure_kind(case, cfg.nodes, cfg.blocks, false, &library, &specs);
        let active = measure_kind(case, cfg.nodes, cfg.blocks, true, &library, &specs);
        let ratio = if silent.p50_ns_per_node > 0.0 {
            round2(active.p50_ns_per_node / silent.p50_ns_per_node)
        } else {
            0.0
        };
        kind_rows.push(json!({
            "label": case.label,
            "kind": case.kind,
            "silent_ns_per_node": silent.p50_ns_per_node,
            "silent_1k_rt_pct": silent.projected_1k_rt_pct,
            "active_ns_per_node": active.p50_ns_per_node,
            "active_p99_ns_per_node": active.p99_ns_per_node,
            "active_1k_rt_pct": active.projected_1k_rt_pct,
            "active_over_silent_x": ratio,
            "allocs": silent.allocs + active.allocs,
            "active_peak": active.peak_abs,
        }));
        metrics.push(json!({
            "scenario": case.label, "metric": "silent_ns_per_node", "unit": "ns", "direction": "lower-is-better", "value": silent.p50_ns_per_node
        }));
        metrics.push(json!({
            "scenario": case.label, "metric": "active_ns_per_node", "unit": "ns", "direction": "lower-is-better", "value": active.p50_ns_per_node
        }));
    }

    let mut timeline_rows = Vec::with_capacity(cfg.tracks.len());
    for &tracks in &cfg.tracks {
        eprintln!(
            "[profile_core] profiling timeline sub-phases tracks={tracks} notes={} ...",
            tracks * cfg.notes_per_track
        );
        let row = profile_timeline_phases(tracks, cfg.notes_per_track);
        let label = format!("timeline_{tracks}t");
        metrics.push(json!({
            "scenario": label, "metric": "parse_ms", "unit": "ms", "direction": "lower-is-better", "value": row["parse_ms"]
        }));
        metrics.push(json!({
            "scenario": label, "metric": "check_ms", "unit": "ms", "direction": "lower-is-better", "value": row["check_ms"]
        }));
        metrics.push(json!({
            "scenario": label, "metric": "raw_apply_50_ms", "unit": "ms", "direction": "lower-is-better", "value": row["raw_apply_50_ms"]
        }));
        metrics.push(json!({
            "scenario": label, "metric": "change_known_50_ms", "unit": "ms", "direction": "lower-is-better", "value": row["change_known_50_ms"]
        }));
        metrics.push(json!({
            "scenario": label, "metric": "song_update_50_ms", "unit": "ms", "direction": "lower-is-better", "value": row["song_update_50_ms"]
        }));
        timeline_rows.push(row);
    }

    let report = json!({
        "schema": "openjammer.perf.profile.v1",
        "sample_rate": SAMPLE_RATE,
        "block_frames": BLOCK,
        "nodes_per_kind": cfg.nodes,
        "blocks": cfg.blocks,
        "kinds": kind_rows,
        "timeline_phases": timeline_rows,
        "metrics": metrics,
    });

    if let Some(path) = &cfg.json_out {
        if let Some(parent) = path.parent()
            && !parent.as_os_str().is_empty()
        {
            std::fs::create_dir_all(parent).expect("create json parent");
        }
        std::fs::write(
            path,
            format!("{}\n", serde_json::to_string_pretty(&report).unwrap()),
        )
        .expect("write json report");
    }

    println!("# OpenJammer Per-Kind DSP & Timeline Sub-Phase Profile\n");
    println!("## Per-Kind Silent vs Active Cost (64f @ 48 kHz, budget = 1,333 us)");
    println!("| Kind | Silent (ns/node) | Silent 1k (% RT) | Active (ns/node) | Active 1k (% RT) | Active/Silent | Allocs | Peak |");
    println!("|---|---:|---:|---:|---:|---:|---:|---:|");
    for r in &kind_rows {
        println!(
            "| {} | {} | {}% | {} | {}% | {}x | {} | {} |",
            r["label"].as_str().unwrap_or(""),
            r["silent_ns_per_node"],
            r["silent_1k_rt_pct"],
            r["active_ns_per_node"],
            r["active_1k_rt_pct"],
            r["active_over_silent_x"],
            r["allocs"],
            r["active_peak"],
        );
    }

    println!("\n## Timeline Sub-Phase Breakdown (50-note batch edit)");
    println!("| Tracks | Notes | Parse (ms) | Check (ms) | Song::from_patch (ms) | Raw apply_all 50 (ms) | change_known 50 (ms) | Validation Overhead (ms) | Song::clone (ms) | Song::update 50 (ms) |");
    println!("|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|");
    for r in &timeline_rows {
        println!(
            "| {} | {} | {} | {} | {} | {} | {} | {} | {} | {} |",
            r["tracks"],
            r["total_notes"],
            r["parse_ms"],
            r["check_ms"],
            r["from_patch_ms"],
            r["raw_apply_50_ms"],
            r["change_known_50_ms"],
            r["validation_overhead_50_ms"],
            r["song_clone_ms"],
            r["song_update_50_ms"],
        );
    }
}
