//! Sustained 1,000-instrument soak, real-time jitter, CPU-vs-wall preemption,
//! zero-allocation, and memory-leak profiler for OpenJammer core.
//!
//! Runs sustained playback across loop boundaries while injecting periodic live
//! song note edits and patch hot-swaps, recording:
//! - Both pure on-CPU thread time (`CLOCK_THREAD_CPUTIME_ID` on Linux — immune
//!   to noisy neighbor preemption on shared VMs/CI) and wall-clock time, plus
//!   their difference (OS scheduling preemption jitter).
//! - First-quarter vs. last-quarter p50/p99 stability drift.
//! - Zero-allocation guarantee (`GlobalAlloc` counting on the audio thread) and
//!   zero non-finite audio samples (NaN/Inf) across the entire soak.
//! - Periodic RSS/HWM memory sampling (`/proc/self/status`) and RSS drift rate
//!   (MiB/min) to expose memory leaks under sustained playback + live edits.
//!
//! Emits structured `openjammer.perf.soak.v1` JSON (compatible with
//! `scripts/perf/core-diff.ts`) plus a Markdown report.
//!
//! Usage:
//!   cargo run --release -p oj --example soak_core -- \
//!     [--quick] [--tracks 1000] [--active-ratio 0.25] [--audio-seconds 20] \
//!     [--edit-every-blocks 250] [--json out.json]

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
use std::fmt::Write as _;
use std::path::PathBuf;
use std::time::Instant;

const SAMPLE_RATE: u32 = 48_000;
const PPQ: u32 = 960;
const BAR_TICKS: u32 = PPQ * 4;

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

// ---- Pure on-CPU thread clock (Linux CLOCK_THREAD_CPUTIME_ID) ----

#[cfg(target_os = "linux")]
fn thread_cpu_ns() -> Option<u64> {
    let mut ts = libc::timespec {
        tv_sec: 0,
        tv_nsec: 0,
    };
    // SAFETY: `ts` is a valid mutable `timespec` pointer for `clock_gettime`.
    let rc = unsafe { libc::clock_gettime(libc::CLOCK_THREAD_CPUTIME_ID, &mut ts) };
    if rc == 0 {
        Some((ts.tv_sec as u64) * 1_000_000_000 + (ts.tv_nsec as u64))
    } else {
        None
    }
}

#[cfg(not(target_os = "linux"))]
fn thread_cpu_ns() -> Option<u64> {
    None
}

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

// ---- CLI ----

struct Config {
    tracks: usize,
    notes_per_track: usize,
    active_ratio: f64,
    automation_lanes: usize,
    audio_seconds: f64,
    edit_every_blocks: usize,
    callback_frames: usize,
    json_out: Option<PathBuf>,
}

impl Default for Config {
    fn default() -> Self {
        Self {
            tracks: 1000,
            notes_per_track: 100,
            active_ratio: 0.25,
            automation_lanes: 64,
            audio_seconds: 10.0,
            edit_every_blocks: 250,
            callback_frames: 128,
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
                cfg.tracks = 100;
                cfg.notes_per_track = 64;
                cfg.audio_seconds = 3.0;
                cfg.edit_every_blocks = 120;
            }
            "--tracks" => {
                cfg.tracks = args
                    .next()
                    .expect("--tracks requires an integer")
                    .parse()
                    .expect("invalid --tracks");
            }
            "--notes-per-track" => {
                cfg.notes_per_track = args
                    .next()
                    .expect("--notes-per-track requires an integer")
                    .parse()
                    .expect("invalid --notes-per-track");
            }
            "--active-ratio" => {
                cfg.active_ratio = args
                    .next()
                    .expect("--active-ratio requires 0..=1")
                    .parse::<f64>()
                    .expect("invalid --active-ratio")
                    .clamp(0.0, 1.0);
            }
            "--automation-lanes" => {
                cfg.automation_lanes = args
                    .next()
                    .expect("--automation-lanes requires an integer")
                    .parse()
                    .expect("invalid --automation-lanes");
            }
            "--audio-seconds" => {
                cfg.audio_seconds = args
                    .next()
                    .expect("--audio-seconds requires a float")
                    .parse()
                    .expect("invalid --audio-seconds");
            }
            "--edit-every-blocks" => {
                cfg.edit_every_blocks = args
                    .next()
                    .expect("--edit-every-blocks requires an integer")
                    .parse()
                    .expect("invalid --edit-every-blocks");
            }
            "--callback-frames" => {
                cfg.callback_frames = args
                    .next()
                    .expect("--callback-frames requires 64|128|256")
                    .parse()
                    .expect("invalid --callback-frames");
            }
            "--json" => {
                cfg.json_out = Some(PathBuf::from(args.next().expect("--json requires a path")));
            }
            "--help" | "-h" => {
                eprintln!(
                    "Usage: soak_core [--quick] [--tracks 1000] [--notes-per-track 100] \
                     [--active-ratio 0.25] [--automation-lanes 64] [--audio-seconds 10.0] \
                     [--edit-every-blocks 250] [--callback-frames 128] [--json out.json]"
                );
                std::process::exit(0);
            }
            other => panic!("unknown argument: {other}"),
        }
    }
    assert!(cfg.tracks > 0, "--tracks must be > 0");
    assert!(cfg.notes_per_track > 0, "--notes-per-track must be > 0");
    assert!(
        cfg.audio_seconds.is_finite() && cfg.audio_seconds > 0.0,
        "--audio-seconds must be finite and > 0"
    );
    assert!(
        cfg.callback_frames >= BLOCK && cfg.callback_frames.is_multiple_of(BLOCK),
        "--callback-frames must be a positive multiple of {BLOCK}"
    );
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

fn summarize_us(samples: &[f64], budget_us: f64) -> Value {
    let mut sorted = samples.to_vec();
    sorted.sort_by(f64::total_cmp);
    let n = sorted.len().max(1);
    let mean = sorted.iter().sum::<f64>() / n as f64;
    let p50 = percentile(&sorted, 0.50);
    let p95 = percentile(&sorted, 0.95);
    let p99 = percentile(&sorted, 0.99);
    let max = sorted.last().copied().unwrap_or(0.0);
    let over = sorted.iter().filter(|&&x| x > budget_us).count();
    json!({
        "samples": sorted.len(),
        "p50_us": round2(p50),
        "p95_us": round2(p95),
        "p99_us": round2(p99),
        "max_us": round2(max),
        "mean_us": round2(mean),
        "budget_pct_mean": round2(mean / budget_us * 100.0),
        "budget_pct_p50": round2(p50 / budget_us * 100.0),
        "over_budget": over,
        "xrun_rate_pct": round2(over as f64 / n as f64 * 100.0),
    })
}

fn generate_soak_set(cfg: &Config) -> (String, String, usize) {
    let tracks = cfg.tracks;
    let active_tracks = ((tracks as f64 * cfg.active_ratio).round() as usize)
        .clamp(usize::from(cfg.active_ratio > 0.0), tracks);
    // Short 4-bar loop so sustained soak exercises repeated loop wraps & voice release.
    let loop_bars = 4u32;
    let song_bars = ((cfg.notes_per_track / 4).max(8)) as u32;
    let song_ticks = song_bars * BAR_TICKS;

    let mut patch = String::with_capacity(tracks * 300);
    let mut song = String::with_capacity(tracks * cfg.notes_per_track * 64 + tracks * 128);
    let _ = writeln!(
        patch,
        "node transport ctl.transport autoplay=0 bpm=120 loop=1 loop_to={}",
        loop_bars * 4
    );
    let _ = writeln!(song, "node song song name=\"Soak_{tracks}\" ppq={PPQ}");

    let mut mix_inputs = Vec::with_capacity(tracks);
    for i in 0..tracks {
        let tid = format!("t{i}");
        let iid = format!("i{i}");
        let pan_id = format!("p{i}");
        let gain_id = format!("g{i}");
        let (kind, params) = match i % 4 {
            0 => ("audio.poly", "level=0.25 attack=0.005 release=0.15"),
            1 => ("audio.pluck", "level=0.35 decay=0.3"),
            2 => ("audio.drums", "level=0.5"),
            _ => ("audio.synth", "level=0.22 cutoff=1800 unison=1"),
        };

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

        let gain = 1.0 / (tracks as f32).sqrt().max(1.0);
        let _ = writeln!(
            song,
            "node {tid} track name=\"Track {i}\" order={i} gain={gain:.4}"
        );
        let _ = writeln!(song, "node m{i} midi name=\"M{i}\" len={song_ticks}");

        let is_active = i < active_tracks;
        let start_offset = if is_active { 0 } else { loop_bars * BAR_TICKS };
        let span = song_ticks.saturating_sub(start_offset).max(PPQ);
        let step = (span / (cfg.notes_per_track as u32).max(1)).max(120);
        for n in 0..cfg.notes_per_track {
            let at = start_offset + (n as u32) * step;
            if at >= song_ticks {
                break;
            }
            let len = (step * 3 / 4).clamp(120, 960);
            let key = if i % 4 == 2 {
                [36, 42, 38, 42][n % 4]
            } else {
                36 + ((i * 5 + n * 7) % 48) as u32
            };
            let _ = writeln!(
                song,
                "node m{i}.n{n} note of=\"m{i}\" at={at} len={len} key={key} vel=82"
            );
        }
        let _ = writeln!(
            song,
            "node c{i} clip track=\"{tid}\" source=\"m{i}\" at=0 len={song_ticks} start=0"
        );
    }

    for l in 0..cfg.automation_lanes.min(tracks) {
        let mut pts = String::new();
        for p in 0..8u32 {
            if p > 0 {
                pts.push(' ');
            }
            let _ = write!(
                pts,
                "{}:{:.2}",
                p * (BAR_TICKS / 2),
                -14.0 + (p % 4) as f32 * 3.5
            );
        }
        let _ = writeln!(
            song,
            "node auto_{l} automation track=\"t{l}\" target=\"gain\" state=\"Play\" interp=\"Linear\" points=\"{pts}\""
        );
    }

    let mut mix_idx = 0usize;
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
    let master = layer.pop().unwrap();
    let _ = writeln!(patch, "node out audio.out");
    let _ = writeln!(patch, "wire {master}.audio -> out.audio");
    (patch, song, active_tracks)
}

fn main() {
    let cfg = parse_args();
    let (patch_text, song_text, active_tracks) = generate_soak_set(&cfg);

    let library = Library::discover(&kinds::roots(None, &[]));
    let specs = library.specs();
    let patch = Patch::parse_with(&patch_text, &specs).expect("parse soak patch");
    let program = compile(&patch, &specs).expect("compile soak patch");
    let mut song_patch = Patch::parse(&song_text).expect("parse soak song");
    oj::timeline::check(&song_patch).expect("check soak song");
    let song = Song::from_patch(&song_patch);

    let mut sandbox = Sandbox::new(BLOCK).expect("sandbox");
    sandbox.live = true;
    sandbox.set_song(song);
    let mut player = Player::with_sandbox(program, &library, SAMPLE_RATE, sandbox).expect("player");
    player.prime();
    player.warm_audio(usize::MAX);
    player
        .sandbox
        .transports
        .ask("transport", Command::Play)
        .expect("play");

    // Warm up steady state before recording soak metrics.
    for _ in 0..64 {
        player.advance(BLOCK, &mut |_, _| {});
        player.sandbox.output.clear();
    }

    let chunks = cfg.callback_frames / BLOCK;
    let total_frames = (cfg.audio_seconds * f64::from(SAMPLE_RATE)).round() as usize;
    let total_callbacks = total_frames.div_ceil(cfg.callback_frames);
    let budget_us = cfg.callback_frames as f64 / f64::from(SAMPLE_RATE) * 1e6;

    let mut wall_us = Vec::with_capacity(total_callbacks);
    let mut cpu_us: Vec<f64> = Vec::with_capacity(total_callbacks);
    let mut preempt_us: Vec<f64> = Vec::with_capacity(total_callbacks);
    let mut rss_samples: Vec<(f64, f64)> = Vec::new();
    let mut song_edit_times_ms: Vec<f64> = Vec::new();

    let (rss_start, _) = read_memory_mib();
    if let Some(r) = rss_start {
        rss_samples.push((0.0, r));
    }

    let f_start = oj_wire::held_up()[0];
    let soak_started = Instant::now();
    let mut total_allocs = 0u64;
    let mut non_finite = 0u64;
    let mut peak_abs: f32 = 0.0;
    let mut live_edit_seq = 0usize;
    let sample_rss_every = (total_callbacks / 10).max(1);

    eprintln!(
        "[soak_core] soaking tracks={} (active={active_tracks}) audio={:.1}s callbacks={total_callbacks} ({}f) edit_every={} ...",
        cfg.tracks, cfg.audio_seconds, cfg.callback_frames, cfg.edit_every_blocks
    );

    for cb in 0..total_callbacks {
        let ((w_us, c_us), allocs) = measure_allocs(|| {
            let cpu0 = thread_cpu_ns();
            let t0 = Instant::now();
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
            let w = t0.elapsed().as_secs_f64() * 1e6;
            let c = cpu0
                .zip(thread_cpu_ns())
                .map(|(a, b)| b.saturating_sub(a) as f64 / 1e3);
            (w, c)
        });
        total_allocs += allocs;
        wall_us.push(w_us);
        if let Some(c) = c_us {
            cpu_us.push(c);
            preempt_us.push((w_us - c).max(0.0));
        }

        // Inject periodic live timeline note edits between callbacks
        if cfg.edit_every_blocks > 0 && cb > 0 && cb % cfg.edit_every_blocks == 0 {
            live_edit_seq += 1;
            let op_line = format!(
                "node m0.soak_{live_edit_seq} note of=\"m0\" at={} len=240 key={} vel=86",
                (live_edit_seq * 240) % (4 * BAR_TICKS as usize),
                56 + (live_edit_seq % 16)
            );
            let ops = vec![Op::parse(&op_line).unwrap().unwrap()];
            let e0 = Instant::now();
            let changed = oj_timeline::host::change_known(&mut song_patch, &ops, true).unwrap();
            let mut playing = player.sandbox.song().clone();
            if let Some((before, after)) = &changed.touched {
                playing.update(&song_patch, before, after);
            }
            player.sandbox.set_song(playing);
            song_edit_times_ms.push(e0.elapsed().as_secs_f64() * 1e3);
        }

        if (cb + 1).is_multiple_of(sample_rss_every)
            && let (Some(r), _) = read_memory_mib()
        {
            rss_samples.push((soak_started.elapsed().as_secs_f64(), r));
        }
    }

    let soak_wall_s = soak_started.elapsed().as_secs_f64();
    let total_minflt = oj_wire::held_up()[0] - f_start;
    let (rss_end, hwm_end) = read_memory_mib();
    let rss_delta_mib = match (rss_start, rss_end) {
        (Some(a), Some(b)) => Some(round2(b - a)),
        _ => None,
    };
    let rss_drift_mib_per_min = rss_delta_mib.map(|d| round2(d / (soak_wall_s / 60.0).max(0.001)));

    let wall_summary = summarize_us(&wall_us, budget_us);
    let cpu_measured = !cpu_us.is_empty();
    let cpu_summary = cpu_measured.then(|| summarize_us(&cpu_us, budget_us));
    let preempt_summary = cpu_measured.then(|| summarize_us(&preempt_us, budget_us));

    // First-quarter vs last-quarter stability drift (CPU when available, else wall)
    let stability_series = if cpu_measured { &cpu_us } else { &wall_us };
    let q = (stability_series.len() / 4).max(1);
    let q1 = summarize_us(&stability_series[..q], budget_us);
    let q4 = summarize_us(&stability_series[stability_series.len() - q..], budget_us);
    let stability_json = if cpu_measured {
        json!({
            "basis": "cpu",
            "q1_cpu_p50_us": q1["p50_us"],
            "q4_cpu_p50_us": q4["p50_us"],
            "q1_cpu_p99_us": q1["p99_us"],
            "q4_cpu_p99_us": q4["p99_us"],
        })
    } else {
        json!({
            "basis": "wall",
            "q1_cpu_p50_us": Value::Null,
            "q4_cpu_p50_us": Value::Null,
            "q1_cpu_p99_us": Value::Null,
            "q4_cpu_p99_us": Value::Null,
            "q1_wall_p50_us": q1["p50_us"],
            "q4_wall_p50_us": q4["p50_us"],
            "q1_wall_p99_us": q1["p99_us"],
            "q4_wall_p99_us": q4["p99_us"],
        })
    };

    song_edit_times_ms.sort_by(f64::total_cmp);
    let edit_p50_ms = round2(percentile(&song_edit_times_ms, 0.50));
    let edit_max_ms = round2(song_edit_times_ms.last().copied().unwrap_or(0.0));

    let label = format!("soak_{}t", cfg.tracks);
    let mut metrics = Vec::new();
    if let Some(cpu) = &cpu_summary {
        metrics.push(json!({ "scenario": label, "metric": "cpu.p50", "unit": "us", "direction": "lower-is-better", "value": cpu["p50_us"] }));
        metrics.push(json!({ "scenario": label, "metric": "cpu.p99", "unit": "us", "direction": "lower-is-better", "value": cpu["p99_us"] }));
        metrics.push(json!({ "scenario": label, "metric": "cpu.budget_pct", "unit": "%", "direction": "lower-is-better", "value": cpu["budget_pct_mean"] }));
    }
    metrics.push(json!({ "scenario": label, "metric": "wall.p50", "unit": "us", "direction": "lower-is-better", "value": wall_summary["p50_us"] }));
    metrics.push(json!({ "scenario": label, "metric": "wall.p99", "unit": "us", "direction": "lower-is-better", "value": wall_summary["p99_us"] }));
    if let Some(preempt) = &preempt_summary {
        metrics.push(json!({ "scenario": label, "metric": "preempt.p99", "unit": "us", "direction": "lower-is-better", "value": preempt["p99_us"] }));
    }
    metrics.push(json!({ "scenario": label, "metric": "audio_thread_allocs", "unit": "calls", "direction": "lower-is-better", "value": total_allocs }));
    metrics.push(json!({ "scenario": label, "metric": "non_finite_samples", "unit": "samples", "direction": "lower-is-better", "value": non_finite }));
    metrics.push(json!({ "scenario": label, "metric": "live_song_edit.p50", "unit": "ms", "direction": "lower-is-better", "value": edit_p50_ms }));
    if let Some(delta) = rss_delta_mib {
        metrics.push(json!({ "scenario": label, "metric": "rss_delta_mib", "unit": "MiB", "direction": "lower-is-better", "value": delta }));
    }

    let report = json!({
        "schema": "openjammer.perf.soak.v1",
        "sample_rate": SAMPLE_RATE,
        "callback_frames": cfg.callback_frames,
        "budget_us": round2(budget_us),
        "tracks": cfg.tracks,
        "active_tracks": active_tracks,
        "notes_per_track": cfg.notes_per_track,
        "audio_seconds": cfg.audio_seconds,
        "soak_wall_seconds": round2(soak_wall_s),
        "cpu_time_measured": cpu_measured,
        "cpu_us": cpu_summary,
        "wall_us": wall_summary,
        "preempt_us": preempt_summary,
        "stability": stability_json,
        "integrity": {
            "audio_thread_allocs": total_allocs,
            "non_finite_samples": non_finite,
            "minflt": total_minflt,
            "peak_abs": round2(f64::from(peak_abs)),
        },
        "live_edits": {
            "count": song_edit_times_ms.len(),
            "p50_ms": edit_p50_ms,
            "max_ms": edit_max_ms,
        },
        "memory": {
            "rss_start_mib": rss_start,
            "rss_end_mib": rss_end,
            "hwm_mib": hwm_end,
            "rss_delta_mib": rss_delta_mib,
            "rss_drift_mib_per_min": rss_drift_mib_per_min,
            "samples": rss_samples.iter().map(|(t, r)| json!({ "sec": round2(*t), "rss_mib": r })).collect::<Vec<_>>(),
        },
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

    println!("# OpenJammer Sustained Core Soak Report\n");
    println!(
        "- Tracks: **{}** ({} active) | Audio soaked: **{:.1}s** ({} callbacks × {}f @ 48 kHz, budget {:.0} us)",
        cfg.tracks, active_tracks, cfg.audio_seconds, total_callbacks, cfg.callback_frames, budget_us
    );
    if let (Some(cpu), Some(preempt)) = (&cpu_summary, &preempt_summary) {
        println!(
            "- Pure CPU time (`CLOCK_THREAD_CPUTIME_ID`): p50 **{} us** / p99 **{} us** ({}% mean budget, {} xruns)",
            cpu["p50_us"], cpu["p99_us"], cpu["budget_pct_mean"], cpu["over_budget"]
        );
        println!(
            "- Wall-clock time: p50 **{} us** / p99 **{} us** | OS preemption p99: **{} us**",
            wall_summary["p50_us"], wall_summary["p99_us"], preempt["p99_us"]
        );
        println!(
            "- Stability (Q1 → Q4 CPU p50): **{} us → {} us** | Integrity: allocs=**{}**, NaN/Inf=**{}**, minflt=**{}**, peak=**{}**",
            q1["p50_us"], q4["p50_us"], total_allocs, non_finite, total_minflt, round2(f64::from(peak_abs))
        );
    } else {
        println!("- Pure CPU time: **unavailable** on this OS (reporting wall-clock only)");
        println!(
            "- Wall-clock time: p50 **{} us** / p99 **{} us** | OS preemption: **unavailable**",
            wall_summary["p50_us"], wall_summary["p99_us"]
        );
        println!(
            "- Stability (Q1 → Q4 wall p50): **{} us → {} us** | Integrity: allocs=**{}**, NaN/Inf=**{}**, minflt=**{}**, peak=**{}**",
            q1["p50_us"], q4["p50_us"], total_allocs, non_finite, total_minflt, round2(f64::from(peak_abs))
        );
    }
    let fmt_opt = |v: Option<f64>| v.map_or_else(|| "n/a".to_string(), |x| format!("{x:.1}"));
    println!(
        "- Live song edits ({} injected): p50 **{} ms**, max **{} ms** | Memory RSS: **{} → {} MiB** (delta **{} MiB**)",
        song_edit_times_ms.len(),
        edit_p50_ms,
        edit_max_ms,
        fmt_opt(rss_start),
        fmt_opt(rss_end),
        fmt_opt(rss_delta_mib),
    );
}
