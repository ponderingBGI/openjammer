# OpenJammer Performance, Profiling & Regression Tooling

Reproducible benchmarks, profilers, and regression gates covering the Rust audio
engine (`core/oj*`), CLAP plugin hosting (`oj-plughost` / `oj-wire`), `oj-web`
WASM binary size, huge music libraries (10k–100k items), and huge-song agent
workflows (10–1,000+ tracks).

## Quick Commands

### Fast Local Rust Release Env

`core/Cargo.toml` sets `[profile.release] codegen-units = 1` for shipping
binaries. On shared 4-CPU dev/CI hosts, use 16 codegen units with LTO disabled
for fast local benchmark iteration:

```bash
export CARGO_PROFILE_RELEASE_LTO=off
export CARGO_PROFILE_RELEASE_CODEGEN_UNITS=16
export CARGO_PROFILE_RELEASE_OPT_LEVEL=2
export OJ_FOREGROUND=1
```

### 1. Core Audio Engine & 1,000-Instrument Suite (`bench_core`)

Measures cold load/parse/compile, 64/128/256-sample audio callback latency
(`p50`/`p95`/`p99`/`p99.9`/`max`/xruns @ 48 kHz), zero audio-thread heap
allocations (`GlobalAlloc`), per-kind CPU hotspots (`oj::cost::Costs`), live
patch hot-swaps, 1- and 50-note timeline edits, offline WAV render (`x RT`), and
`VmRSS`/`VmHWM`.

```bash
cargo run --release --manifest-path core/Cargo.toml -p oj --example bench_core -- \
  --tracks 10,100,500,1000 --notes-per-track 100 --active-ratio 0.25 \
  --automation-lanes 64 --json perf-results/core.json
```

### 2. Isolated Per-Kind DSP & Timeline Sub-Phase Profiler (`profile_core`)

Measures silent-vs-active `ns/node` and projected 1,000-node % RT for 15 shipped
DSP kinds plus timeline `parse`/`check`/`from_patch`/`raw apply_all`/`change_known`/`update`.

```bash
cargo run --release --manifest-path core/Cargo.toml -p oj --example profile_core -- \
  --nodes 200 --blocks 200 --tracks 100,500,1000 --json perf-results/profile.json
```

### 3. Sustained 1,000-Instrument Soak, CPU-vs-Wall & Memory-Leak Profiler (`soak_core`)

Records both pure on-CPU thread time (`CLOCK_THREAD_CPUTIME_ID` — immune to
shared-VM preemption) and wall-clock time across loop wraps + injected live
song edits, Q1→Q4 drift, zero-alloc/NaN integrity, and RSS drift.

```bash
cargo run --release --manifest-path core/Cargo.toml -p oj --example soak_core -- \
  --tracks 1000 --audio-seconds 10 --edit-every-blocks 250 --json perf-results/soak.json
```

### 4. CLAP Plugin Hosting Scaling & Crash-Isolation (`bench_plugins`)

Uses in-repo `oj-plughost` + `oj-plugtest` (no external plugins required) to
measure cold/warm scan scaling (+ crash-on-scan quarantine), 1–32 concurrent
hosted plugin IPC latency, and mid-playback crash survival.

```bash
cargo build --release --manifest-path core/Cargo.toml -p oj-plughost -p oj-plugtest
cargo run --release --manifest-path core/Cargo.toml -p oj --example bench_plugins -- \
  --scan-counts 1,5,10 --instances 1,4,8,16,32 --json perf-results/plugins.json
```

### 5. `oj-web` WASM Binary Size Budget (`check-wasm-size.ts`)

Checks raw (< 1,800,000 B) and gzipped (< 660,000 B) budgets matching
`core/oj/tests/web.rs` with per-section byte attribution:

```bash
bun scripts/perf/check-wasm-size.ts --build --json perf-results/wasm-size.json
```

### 6. Huge Music Library & Agent-Song Benchmarks

```bash
bun scripts/perf/library-search-bench.ts --sizes 10000,50000,100000 --json perf-results/library.json
bun scripts/perf/agent-song-bench.ts --tracks 10,100,500 --notes-per-track 64 --json perf-results/agent.json
```

### 7. Unified Orchestrator & Before/After Diff Gate

```bash
bun scripts/perf/run-core-suite.ts --quick --out-dir perf-results/after --baseline-dir perf-results/before
bun scripts/perf/core-diff.ts perf-results/before/core.json perf-results/after/core.json --fail-regression-pct 15
```
