//! Plugin hosting scaling, scan caching, IPC block-latency, and crash-recovery
//! benchmark harness for OpenJammer (`oj` + `oj-wire` + `oj-plughost` + `oj-plugtest`).
//!
//! Uses the in-repo `oj-plugtest` CLAP test suite so it runs deterministically
//! with zero external plugin downloads. Build prerequisites:
//!   cargo build --release -p oj-plughost -p oj-plugtest
//!   cargo run --release -p oj --example bench_plugins -- --json /tmp/plugins-baseline.json

use oj::kinds::{self, Library};
use oj::play::Player;
use oj::sandbox::Sandbox;
use oj::BLOCK;
use oj_core::{compile, Patch};
use serde_json::{json, Value};
use std::fmt::Write as _;
use std::path::{Path, PathBuf};
use std::time::Instant;

const SAMPLE_RATE: u32 = 48_000;
const GAIN_KIND: &str = "clap.org.openjammer.test.gain";
const TONE_KIND: &str = "clap.org.openjammer.test.tone";
const MANY_KIND: &str = "clap.org.openjammer.test.many";
const CRASH_KIND: &str = "clap.org.openjammer.test.crash";

struct Config {
    scan_counts: Vec<usize>,
    instance_counts: Vec<usize>,
    blocks: usize,
    live_mode: bool,
    json_out: Option<PathBuf>,
}

impl Default for Config {
    fn default() -> Self {
        Self {
            scan_counts: vec![1, 5, 10],
            instance_counts: vec![1, 4, 8, 16, 32],
            blocks: 256,
            live_mode: true,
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
                cfg.scan_counts = vec![1, 5];
                cfg.instance_counts = vec![1, 4, 8];
                cfg.blocks = 128;
            }
            "--scan-counts" => {
                cfg.scan_counts = args
                    .next()
                    .expect("--scan-counts requires comma-separated ints")
                    .split(',')
                    .filter(|s| !s.is_empty())
                    .map(|s| s.parse().expect("invalid scan count"))
                    .collect();
            }
            "--instances" => {
                cfg.instance_counts = args
                    .next()
                    .expect("--instances requires comma-separated ints")
                    .split(',')
                    .filter(|s| !s.is_empty())
                    .map(|s| s.parse().expect("invalid instance count"))
                    .collect();
            }
            "--blocks" => {
                cfg.blocks = args
                    .next()
                    .expect("--blocks requires a value")
                    .parse()
                    .expect("invalid --blocks");
            }
            "--mode" => {
                cfg.live_mode = match args.next().expect("--mode requires live|offline").as_str() {
                    "live" => true,
                    "offline" => false,
                    other => panic!("unknown --mode '{other}' (expected live|offline)"),
                };
            }
            "--json" => {
                cfg.json_out = Some(PathBuf::from(args.next().expect("--json requires a path")));
            }
            "--help" | "-h" => {
                eprintln!(
                    "Usage: bench_plugins [--quick] [--mode live|offline] [--scan-counts 1,5,10] \
                     [--instances 1,4,8,16,32] [--blocks 256] [--json out.json]"
                );
                std::process::exit(0);
            }
            other => panic!("unknown argument: {other}"),
        }
    }
    assert!(
        cfg.scan_counts.iter().all(|&c| c > 0),
        "--scan-counts must contain positive integers"
    );
    assert!(
        !cfg.instance_counts.is_empty() && cfg.instance_counts.iter().all(|&c| c > 0),
        "--instances must contain positive integers"
    );
    assert!(cfg.blocks > 0, "--blocks must be > 0");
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

fn locate_artifacts() -> (PathBuf, PathBuf) {
    let exe = std::env::current_exe().expect("current_exe");
    // target/<profile>/examples/bench_plugins -> target/<profile>
    let profile_dir = exe
        .parent()
        .and_then(Path::parent)
        .expect("profile dir")
        .to_path_buf();

    let host = std::env::var_os("OJ_PLUGHOST")
        .map(PathBuf::from)
        .unwrap_or_else(|| {
            profile_dir.join(format!("oj-plughost{}", std::env::consts::EXE_SUFFIX))
        });
    assert!(
        host.is_file(),
        "oj-plughost not found at {} (build with `cargo build --release -p oj-plughost` or set OJ_PLUGHOST)",
        host.display()
    );

    let lib_name = match std::env::consts::OS {
        "windows" => "oj_plugtest.dll",
        "macos" => "liboj_plugtest.dylib",
        _ => "liboj_plugtest.so",
    };
    let plugtest = std::env::var_os("OJ_PLUGTEST")
        .map(PathBuf::from)
        .unwrap_or_else(|| profile_dir.join(lib_name));
    assert!(
        plugtest.is_file(),
        "oj-plugtest library not found at {} (build with `cargo build --release -p oj-plugtest` or set OJ_PLUGTEST)",
        plugtest.display()
    );

    (host, plugtest)
}

struct ScratchDir(PathBuf);

impl ScratchDir {
    fn new() -> Self {
        let dir = std::env::temp_dir().join(format!("oj-bench-plugins-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).expect("create scratch dir");
        Self(dir)
    }
}

impl Drop for ScratchDir {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

fn bench_scan(count: usize, scratch: &Path, host: &Path, plugtest: &Path) -> Value {
    let case_dir = scratch.join(format!("scan_{count}"));
    let clap_dir = case_dir.join("clap");
    let index_dir = case_dir.join("index");
    std::fs::create_dir_all(&clap_dir).expect("create clap dir");
    std::fs::create_dir_all(&index_dir).expect("create index dir");

    for i in 0..count {
        let dst = clap_dir.join(format!("oj-test-{i:03}.clap"));
        std::fs::copy(plugtest, &dst).expect("copy test clap");
    }
    // Include one crashing plugin bundle to verify crash-isolation overhead.
    std::fs::copy(plugtest, clap_dir.join("crash-on-scan.clap")).expect("copy crash clap");

    let dirs = [clap_dir];
    let t_cold = Instant::now();
    let cold = oj::plugins::scan(&dirs, &index_dir, host).expect("cold plugin scan");
    let cold_ms = t_cold.elapsed().as_secs_f64() * 1e3;

    let t_warm = Instant::now();
    let warm = oj::plugins::scan(&dirs, &index_dir, host).expect("warm plugin scan");
    let warm_ms = t_warm.elapsed().as_secs_f64() * 1e3;

    let _ = std::fs::remove_dir_all(&case_dir);

    json!({
        "bundles": count,
        "crash_bundles": 1,
        "cold_ms": round2(cold_ms),
        "cold_probed": cold.probed,
        "cold_kinds": cold.kinds.len(),
        "cold_quarantined": cold.quarantined.len(),
        "warm_ms": round2(warm_ms),
        "warm_probed": warm.probed,
        "warm_known": warm.known,
        "ms_per_bundle_cold": round2(cold_ms / (count + 1) as f64),
    })
}

fn build_plugin_patch(instances: usize) -> String {
    let mut patch = String::with_capacity(instances * 240);
    let _ = writeln!(patch, "node beat ctl.pulse rate=4");
    let _ = writeln!(
        patch,
        "node steps note.steps s1=60 s2=64 s3=67 s4=72 s5=67 s6=64 s7=60 s8=-1 velocity=0.8"
    );
    let _ = writeln!(patch, "wire beat.tick -> steps.step");

    let mut outputs = Vec::with_capacity(instances);
    for i in 0..instances {
        match i % 3 {
            0 => {
                // Hosted CLAP instrument (Test Tone)
                let _ = writeln!(patch, "node pl{i} {TONE_KIND} level=0.3");
                let _ = writeln!(patch, "wire steps.notes -> pl{i}.notes");
                outputs.push(format!("pl{i}"));
            }
            1 => {
                // Hosted CLAP stereo effect (Test Gain) processing a saw wave
                let _ = writeln!(
                    patch,
                    "node src{i} audio.saw freq={} level=0.1",
                    110 + (i * 17) % 330
                );
                let _ = writeln!(patch, "node pl{i} {GAIN_KIND} gain=0.8");
                let _ = writeln!(patch, "wire src{i}.audio -> pl{i}.audio");
                outputs.push(format!("pl{i}"));
            }
            _ => {
                // Hosted CLAP 200-param effect (Test Many)
                let _ = writeln!(
                    patch,
                    "node src{i} audio.saw freq={} level=0.1",
                    165 + (i * 13) % 280
                );
                let _ = writeln!(patch, "node pl{i} {MANY_KIND} level_1=0.7 level_128=0.8");
                let _ = writeln!(patch, "wire src{i}.audio -> pl{i}.audio");
                outputs.push(format!("pl{i}"));
            }
        }
    }

    // Balanced binary mix tree
    let mut mix_idx = 0usize;
    let mut layer = outputs;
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
    patch
}

fn bench_instances(
    instances: usize,
    cfg: &Config,
    library: &Library,
    specs: &oj_core::Kinds,
) -> Value {
    let text = build_plugin_patch(instances);
    let patch = Patch::parse_with(&text, specs).expect("parse plugin patch");

    let t_comp = Instant::now();
    let program = compile(&patch, specs).expect("compile plugin patch");
    let compile_ms = t_comp.elapsed().as_secs_f64() * 1e3;

    let t_open = Instant::now();
    let sandbox = Sandbox::new(BLOCK).expect("sandbox");
    let mut player = Player::with_sandbox(program, library, SAMPLE_RATE, sandbox).expect("player");
    player.prime();
    let open_activate_ms = t_open.elapsed().as_secs_f64() * 1e3;

    // After synchronous plugin open/activate completes, switch to live deadline
    // mode when requested so `Hosts::collect` exercises the realtime path.
    if cfg.live_mode {
        player.sandbox.live = true;
        player.sandbox.plugins.live = true;
    }

    // Warm up steady IPC rings
    for _ in 0..32 {
        player.advance(BLOCK, &mut |_, _| {});
        player.sandbox.output.clear();
    }

    let mut block_results = Vec::new();
    for callback_frames in [64usize, 128, 256] {
        let chunks = callback_frames / BLOCK;
        let iters = (cfg.blocks / chunks).max(32);
        let mut samples_us = Vec::with_capacity(iters);
        let mut peak_abs: f32 = 0.0;
        let mut non_finite = 0u64;

        for _ in 0..iters {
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
            samples_us.push(b0.elapsed().as_secs_f64() * 1e6);
        }

        samples_us.sort_by(f64::total_cmp);
        let budget_us = callback_frames as f64 / f64::from(SAMPLE_RATE) * 1e6;
        let mean = samples_us.iter().sum::<f64>() / samples_us.len().max(1) as f64;
        let p50 = percentile(&samples_us, 0.50);
        let p95 = percentile(&samples_us, 0.95);
        let p99 = percentile(&samples_us, 0.99);
        let max = samples_us.last().copied().unwrap_or(0.0);
        let over = samples_us.iter().filter(|&&x| x > budget_us).count();

        block_results.push(json!({
            "frames": callback_frames,
            "budget_us": round2(budget_us),
            "p50_us": round2(p50),
            "p95_us": round2(p95),
            "p99_us": round2(p99),
            "max_us": round2(max),
            "mean_us": round2(mean),
            "us_per_instance_mean": round2(mean / instances as f64),
            "budget_pct_mean": round2(mean / budget_us * 100.0),
            "over_budget": over,
            "peak_abs": round2(f64::from(peak_abs)),
            "non_finite_samples": non_finite,
        }));
    }

    json!({
        "instances": instances,
        "compile_ms": round2(compile_ms),
        "open_activate_ms": round2(open_activate_ms),
        "blocks": block_results,
    })
}

fn bench_crash_isolation(library: &Library, specs: &oj_core::Kinds) -> Value {
    // Crash plugin aborts on block 10 while clean sine continues on the other bus.
    let text = format!(
        "node clean audio.sine freq=220 level=0.25\n\
         node src audio.sine freq=440 level=0.25\n\
         node crashy {CRASH_KIND} after=10\n\
         node mix audio.mix\n\
         node out audio.out\n\
         wire src.audio -> crashy.audio\n\
         wire clean.audio -> mix.a\n\
         wire crashy.audio -> mix.b\n\
         wire mix.audio -> out.audio\n"
    );
    let patch = Patch::parse_with(&text, specs).expect("parse crash patch");
    let program = compile(&patch, specs).expect("compile crash patch");
    // Open and activate synchronously first so the crash plugin is guaranteed
    // running before live deadline blocks begin.
    let sandbox = Sandbox::new(BLOCK).expect("sandbox");
    let mut player = Player::with_sandbox(program, library, SAMPLE_RATE, sandbox).expect("player");
    player.prime();
    player.sandbox.live = true;
    player.sandbox.plugins.live = true;

    let mut max_spike_us = 0.0f64;
    let mut non_finite = 0u64;
    let mut crash_block: Option<usize> = None;

    for blk in 0..256 {
        let b0 = Instant::now();
        player.advance(BLOCK, &mut |_, _| {});
        let us = b0.elapsed().as_secs_f64() * 1e6;
        for &s in &player.sandbox.output {
            if !s.is_finite() {
                non_finite += 1;
            }
        }
        player.sandbox.output.clear();
        max_spike_us = max_spike_us.max(us);
        let stopped = matches!(
            player.sandbox.plugins.status("crashy"),
            Some(oj::plugins::Status::Stopped(_))
        ) || !player.sandbox.faults.is_empty();
        if stopped {
            crash_block = Some(blk);
            break;
        }
    }

    let crash_observed = crash_block.is_some();
    let mut post_crash_samples = Vec::new();
    let mut clean_survived = false;

    if crash_observed {
        for _ in 0..64 {
            let b0 = Instant::now();
            player.advance(BLOCK, &mut |_, _| {});
            let us = b0.elapsed().as_secs_f64() * 1e6;
            for &s in &player.sandbox.output {
                if !s.is_finite() {
                    non_finite += 1;
                } else if s.abs() > 0.05 {
                    clean_survived = true;
                }
            }
            player.sandbox.output.clear();
            max_spike_us = max_spike_us.max(us);
            post_crash_samples.push(us);
        }
        post_crash_samples.sort_by(f64::total_cmp);
    }

    json!({
        "crash_observed": crash_observed,
        "crash_block": crash_block,
        "max_block_us": round2(max_spike_us),
        "post_crash_p50_us": crash_observed.then(|| round2(percentile(&post_crash_samples, 0.50))),
        "post_crash_p99_us": crash_observed.then(|| round2(percentile(&post_crash_samples, 0.99))),
        "clean_audio_survived": crash_observed.then_some(clean_survived),
        "non_finite_samples": non_finite,
    })
}

fn main() {
    let cfg = parse_args();
    let (host, plugtest) = locate_artifacts();
    let scratch = ScratchDir::new();

    let grants = scratch.0.join("grants");
    let index = scratch.0.join("index");
    let clap = scratch.0.join("clap");
    std::fs::create_dir_all(&index).expect("create index");
    std::fs::create_dir_all(&clap).expect("create clap");

    // SAFETY: called at startup on the main thread before spawning any threads.
    // Keep HOME intact so compiled shipped WASM kinds stay cached while plugin
    // index and grants remain 100% isolated in the scratch directory.
    unsafe {
        std::env::set_var("OJ_GRANTS", &grants);
        std::env::set_var("OJ_PLUGINS", &index);
        std::env::set_var("OJ_PLUGHOST", &host);
        std::env::remove_var("DISPLAY");
    }

    // ---- 1. Scan scaling benchmarks ----
    let mut scan_results = Vec::new();
    for &count in &cfg.scan_counts {
        eprintln!("[bench_plugins] scanning {count} bundle(s) + 1 crashing bundle ...");
        scan_results.push(bench_scan(count, &scratch.0, &host, &plugtest));
    }

    // ---- 2. Prepare granted test plugins for hosting benchmarks ----
    let clap_file = clap.join("oj-test.clap");
    std::fs::copy(&plugtest, &clap_file).expect("copy oj-test.clap");
    let scanned = oj::plugins::scan(&[clap], &index, &host).expect("scan test plugins");
    for (kind, _) in &scanned.kinds {
        oj::plugins::grant(kind, &clap_file).expect("grant test plugin");
    }

    let library = Library::discover(&kinds::roots(None, &[index]));
    let specs = library.specs();

    // ---- 3. Concurrent hosted plugin scaling ----
    let mut host_results = Vec::new();
    for &n in &cfg.instance_counts {
        eprintln!("[bench_plugins] hosting {n} concurrent CLAP plugin instance(s) ...");
        host_results.push(bench_instances(n, &cfg, &library, &specs));
    }

    // ---- 4. Crash isolation resilience ----
    eprintln!("[bench_plugins] testing crash-isolation latency & survival ...");
    let crash = bench_crash_isolation(&library, &specs);

    // Flatten comparable metrics for core-diff.ts compatibility
    let mut metrics = Vec::new();
    for s in &scan_results {
        let label = format!("scan_{}_bundles", s["bundles"].as_u64().unwrap_or(0));
        metrics.push(json!({
            "scenario": label, "metric": "scan.cold_ms", "unit": "ms", "direction": "lower-is-better", "value": s["cold_ms"]
        }));
        metrics.push(json!({
            "scenario": label, "metric": "scan.warm_ms", "unit": "ms", "direction": "lower-is-better", "value": s["warm_ms"]
        }));
    }
    for h in &host_results {
        let label = format!("{}_plugins", h["instances"].as_u64().unwrap_or(0));
        metrics.push(json!({
            "scenario": label, "metric": "open_activate_ms", "unit": "ms", "direction": "lower-is-better", "value": h["open_activate_ms"]
        }));
        if let Some(b128) = h["blocks"]
            .as_array()
            .and_then(|arr| arr.iter().find(|b| b["frames"] == 128))
        {
            metrics.push(json!({
                "scenario": label, "metric": "block_128f.p50", "unit": "us", "direction": "lower-is-better", "value": b128["p50_us"]
            }));
            metrics.push(json!({
                "scenario": label, "metric": "block_128f.p99", "unit": "us", "direction": "lower-is-better", "value": b128["p99_us"]
            }));
            metrics.push(json!({
                "scenario": label, "metric": "block_128f.budget_pct", "unit": "%", "direction": "lower-is-better", "value": b128["budget_pct_mean"]
            }));
        }
    }

    let mode_label = if cfg.live_mode { "live" } else { "offline" };
    let report = json!({
        "schema": "openjammer.perf.plugins.v1",
        "hosting_mode": mode_label,
        "sample_rate": SAMPLE_RATE,
        "engine_block_frames": BLOCK,
        "scan": scan_results,
        "hosting": host_results,
        "crash_isolation": crash,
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

    println!("# OpenJammer Plugin Hosting Benchmark Scorecard\n");
    println!("## Scan Scaling");
    println!("| Bundles (+1 crash) | Cold (ms) | Warm (ms) | Kinds | Quarantined |");
    println!("|---:|---:|---:|---:|---:|");
    for s in &scan_results {
        println!(
            "| {} | {} | {} | {} | {} |",
            s["bundles"], s["cold_ms"], s["warm_ms"], s["cold_kinds"], s["cold_quarantined"]
        );
    }
    println!("\n## Concurrent CLAP Hosting (mode={mode_label}, `oj-plughost` + `oj-wire`)");
    println!("| Instances | Open/Activate (ms) | 128f p50 / p99 (us) | 128f us/plugin | 128f Budget % | Over Budget |");
    println!("|---:|---:|---:|---:|---:|---:|");
    for h in &host_results {
        let b128 = h["blocks"]
            .as_array()
            .and_then(|arr| arr.iter().find(|b| b["frames"] == 128))
            .unwrap();
        println!(
            "| {} | {} | {} / {} | {} | {}% | {} |",
            h["instances"],
            h["open_activate_ms"],
            b128["p50_us"],
            b128["p99_us"],
            b128["us_per_instance_mean"],
            b128["budget_pct_mean"],
            b128["over_budget"]
        );
    }
    println!(
        "\n## Crash Isolation\ncrash_observed={} crash_block={} max_block_us={} post_crash_p50_us={} post_crash_p99_us={} clean_audio_survived={} non_finite={}",
        crash["crash_observed"],
        crash["crash_block"],
        crash["max_block_us"],
        crash["post_crash_p50_us"],
        crash["post_crash_p99_us"],
        crash["clean_audio_survived"],
        crash["non_finite_samples"]
    );
}
