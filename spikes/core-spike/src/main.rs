//! Core spike: can a graph of 1,000+ plugin nodes run inside one audio block,
//! and how long is the loop from editing a plugin's source to hearing it?
//!
//! It is a measurement, not the new core. See README.md.

use std::time::{Duration, Instant};

#[path = "../kinds/dsp_impl.rs"]
mod dsp;

const BLOCK: usize = 64;
const SAMPLE_RATE: f64 = 48_000.0;
const NONE: u32 = u32::MAX;

// ---------------------------------------------------------------- graph ----

/// A node as a patch describes it: a kind, one parameter, and its sources.
struct Node {
    kind: i32,
    p: f32,
    ins: Vec<usize>,
}

/// One entry of the compiled schedule. Buffers are indices into a small pool.
#[derive(Clone, Copy)]
struct Step {
    kind: i32,
    node: u32,
    in0: u32,
    in1: u32,
    out: u32,
}

struct Schedule {
    steps: Vec<Step>,
    n_bufs: usize,
    out_buf: u32,
}

/// `chains` voices of osc -> (biquad -> gain) x4, each mixed into one bus.
/// Ten nodes per voice.
fn build_graph(chains: usize) -> Vec<Node> {
    let mut nodes = Vec::new();
    let mut bus: Option<usize> = None;
    for c in 0..chains {
        let p = (c % 97) as f32 / 97.0;
        nodes.push(Node {
            kind: dsp::OSC,
            p,
            ins: vec![],
        });
        let mut last = nodes.len() - 1;
        for stage in 0..4 {
            let q = ((c + stage * 13) % 89) as f32 / 89.0;
            nodes.push(Node {
                kind: dsp::BIQUAD,
                p: q,
                ins: vec![last],
            });
            last = nodes.len() - 1;
            nodes.push(Node {
                kind: dsp::GAIN,
                p: q,
                ins: vec![last],
            });
            last = nodes.len() - 1;
        }
        match bus {
            None => {
                // The first voice needs a tenth node too: a unity gain.
                nodes.push(Node {
                    kind: dsp::GAIN,
                    p: 1.25,
                    ins: vec![last],
                });
            }
            Some(b) => nodes.push(Node {
                kind: dsp::MIX,
                p: 0.0,
                ins: vec![b, last],
            }),
        }
        bus = Some(nodes.len() - 1);
    }
    nodes
}

/// Topological sort (Kahn) plus buffer assignment by liveness: a buffer goes
/// back to the free list at its last reader, so a thousand nodes share a few.
fn compile(nodes: &[Node]) -> Schedule {
    let n = nodes.len();
    let mut indeg = vec![0u32; n];
    let mut readers: Vec<Vec<u32>> = vec![Vec::new(); n];
    for (i, node) in nodes.iter().enumerate() {
        indeg[i] = node.ins.len() as u32;
        for &src in &node.ins {
            readers[src].push(i as u32);
        }
    }
    let mut ready: Vec<u32> = (0..n as u32).filter(|&i| indeg[i as usize] == 0).collect();
    ready.reverse();
    let mut order = Vec::with_capacity(n);
    while let Some(i) = ready.pop() {
        order.push(i);
        for &r in &readers[i as usize] {
            indeg[r as usize] -= 1;
            if indeg[r as usize] == 0 {
                ready.push(r);
            }
        }
    }
    assert_eq!(order.len(), n, "graph has a cycle");

    let sink = *order.last().expect("empty graph") as usize;
    let mut uses: Vec<u32> = readers.iter().map(|r| r.len() as u32).collect();
    uses[sink] += 1; // the graph output keeps its buffer
    let mut buf_of = vec![NONE; n];
    let mut free: Vec<u32> = Vec::new();
    let mut n_bufs = 0u32;
    let mut steps = Vec::with_capacity(n);
    for &i in &order {
        let node = &nodes[i as usize];
        let mut ins = [NONE; 2];
        for (slot, &src) in node.ins.iter().enumerate() {
            ins[slot] = buf_of[src];
            uses[src] -= 1;
            if uses[src] == 0 {
                free.push(buf_of[src]); // may be reused as this node's output
            }
        }
        let out = free.pop().unwrap_or_else(|| {
            n_bufs += 1;
            n_bufs - 1
        });
        buf_of[i as usize] = out;
        if uses[i as usize] == 0 {
            free.push(out); // nothing reads this output
        }
        steps.push(Step {
            kind: node.kind,
            node: i,
            in0: ins[0],
            in1: ins[1],
            out,
        });
    }
    Schedule {
        steps,
        n_bufs: n_bufs as usize,
        out_buf: buf_of[sink],
    }
}

// -------------------------------------------------------------- engines ----

trait Engine {
    fn name(&self) -> &'static str;
    fn block(&mut self, sched: &Schedule);
    fn output(&mut self, sched: &Schedule) -> Vec<f32>;
}

/// The kinds linked straight into the host: the speed ceiling.
struct Native {
    states: Vec<[u8; dsp::STATE_BYTES]>,
    bufs: Vec<f32>,
}

impl Native {
    fn new(nodes: &[Node], sched: &Schedule) -> Self {
        let mut states = vec![[0u8; dsp::STATE_BYTES]; nodes.len()];
        for (i, n) in nodes.iter().enumerate() {
            unsafe { dsp::init(n.kind, states[i].as_mut_ptr(), n.p) };
        }
        Native {
            states,
            bufs: vec![0.0; (sched.n_bufs + 1) * BLOCK],
        }
    }
}

impl Engine for Native {
    fn name(&self) -> &'static str {
        "native"
    }
    fn block(&mut self, sched: &Schedule) {
        let base = self.bufs.as_mut_ptr();
        let silent = sched.n_bufs; // an always-zero buffer for unconnected inputs
        let at = |b: u32| unsafe { base.add(if b == NONE { silent } else { b as usize } * BLOCK) };
        for s in &sched.steps {
            unsafe {
                dsp::process(
                    s.kind,
                    self.states[s.node as usize].as_mut_ptr(),
                    at(s.in0),
                    at(s.in1),
                    at(s.out),
                    BLOCK,
                );
            }
        }
    }
    fn output(&mut self, sched: &Schedule) -> Vec<f32> {
        let o = sched.out_buf as usize * BLOCK;
        self.bufs[o..o + BLOCK].to_vec()
    }
}

/// Memory layout the host gives a module: node states, then the buffer pool.
struct Layout {
    states: u32,
    bufs: u32,
    bytes: usize,
}

fn layout(base: usize, n_nodes: usize, n_bufs: usize) -> Layout {
    let states = base;
    let bufs = states + n_nodes * dsp::STATE_BYTES;
    let end = bufs + (n_bufs + 1) * BLOCK * 4;
    Layout {
        states: states as u32,
        bufs: bufs as u32,
        bytes: end - base,
    }
}

#[cfg(feature = "wt")]
mod wt {
    use super::*;
    use wasmtime::{Engine as WEngine, Instance, Memory, Module, Store, TypedFunc};

    /// One wasmtime instance. `copy` keeps the buffer pool on the host side and
    /// copies every port in and out, as two unrelated plugins would need.
    pub struct Wt {
        pub store: Store<()>,
        pub mem: Memory,
        process: TypedFunc<(i32, i32, i32, i32, i32, i32), ()>,
        pub lay: Layout,
        copy: bool,
        host_bufs: Vec<f32>,
    }

    impl Wt {
        pub fn new(
            engine: &WEngine,
            module: &Module,
            nodes: &[Node],
            sched: &Schedule,
            copy: bool,
        ) -> Self {
            let mut store = Store::new(engine, ());
            let inst = Instance::new(&mut store, module, &[]).expect("instantiate");
            let mem = inst
                .get_memory(&mut store, "memory")
                .expect("memory export");
            let base = mem.data_size(&store);
            // In copy mode the module only holds three scratch buffers.
            let lay = layout(base, nodes.len(), if copy { 2 } else { sched.n_bufs });
            mem.grow(&mut store, lay.bytes.div_ceil(65536) as u64)
                .expect("grow");
            let init = inst
                .get_typed_func::<(i32, i32, f32), ()>(&mut store, "oj_init")
                .unwrap();
            for (i, n) in nodes.iter().enumerate() {
                let st = lay.states as i32 + (i * dsp::STATE_BYTES) as i32;
                init.call(&mut store, (n.kind, st, n.p)).unwrap();
            }
            let process = inst.get_typed_func(&mut store, "oj_process").unwrap();
            let host_bufs = vec![0.0; (sched.n_bufs + 1) * BLOCK];
            Wt {
                store,
                mem,
                process,
                lay,
                copy,
                host_bufs,
            }
        }
    }

    impl Engine for Wt {
        fn name(&self) -> &'static str {
            if self.copy {
                "wasmtime, copy per port"
            } else {
                "wasmtime, shared pool"
            }
        }
        fn block(&mut self, sched: &Schedule) {
            let bufs = self.lay.bufs as i32;
            let states = self.lay.states as i32;
            if !self.copy {
                let silent = sched.n_bufs as u32;
                let at = |b: u32| {
                    bufs + (if b == NONE { silent } else { b } as i32) * (BLOCK * 4) as i32
                };
                for s in &sched.steps {
                    let st = states + s.node as i32 * dsp::STATE_BYTES as i32;
                    self.process
                        .call(
                            &mut self.store,
                            (s.kind, st, at(s.in0), at(s.in1), at(s.out), BLOCK as i32),
                        )
                        .unwrap();
                }
                return;
            }
            // Copy mode: scratch 0 and 1 are inputs, scratch 2 is the output.
            let scratch = |k: usize| self.lay.bufs as usize + k * BLOCK * 4;
            for s in &sched.steps {
                for (k, b) in [s.in0, s.in1].into_iter().enumerate() {
                    if b == NONE {
                        continue;
                    }
                    let src = &self.host_bufs[b as usize * BLOCK..(b as usize + 1) * BLOCK];
                    let dst =
                        &mut self.mem.data_mut(&mut self.store)[scratch(k)..scratch(k) + BLOCK * 4];
                    dst.copy_from_slice(as_bytes(src));
                }
                let st = states + s.node as i32 * dsp::STATE_BYTES as i32;
                self.process
                    .call(
                        &mut self.store,
                        (
                            s.kind,
                            st,
                            scratch(0) as i32,
                            scratch(1) as i32,
                            scratch(2) as i32,
                            BLOCK as i32,
                        ),
                    )
                    .unwrap();
                let src = &self.mem.data(&self.store)[scratch(2)..scratch(2) + BLOCK * 4];
                let dst = &mut self.host_bufs[s.out as usize * BLOCK..(s.out as usize + 1) * BLOCK];
                as_bytes_mut(dst).copy_from_slice(src);
            }
        }
        fn output(&mut self, sched: &Schedule) -> Vec<f32> {
            if self.copy {
                let o = sched.out_buf as usize * BLOCK;
                return self.host_bufs[o..o + BLOCK].to_vec();
            }
            let o = self.lay.bufs as usize + sched.out_buf as usize * BLOCK * 4;
            let mut v = vec![0f32; BLOCK];
            as_bytes_mut(&mut v).copy_from_slice(&self.mem.data(&self.store)[o..o + BLOCK * 4]);
            v
        }
    }
}

#[cfg(feature = "wi")]
mod wi {
    use super::*;
    use wasmi::{Engine as WEngine, Instance, Memory, Module, Store, TypedFunc};

    /// The same module in wasmi, a small interpreter for hosts with no JIT.
    pub struct Wi {
        store: Store<()>,
        mem: Memory,
        process: TypedFunc<(i32, i32, i32, i32, i32, i32), ()>,
        lay: Layout,
    }

    impl Wi {
        pub fn new(wasm: &[u8], nodes: &[Node], sched: &Schedule) -> Self {
            let engine = WEngine::default();
            let module = Module::new(&engine, wasm).expect("module");
            let mut store = Store::new(&engine, ());
            let inst = Instance::new(&mut store, &module, &[]).expect("instantiate");
            let mem = inst.get_memory(&store, "memory").expect("memory export");
            let base = mem.data_size(&store);
            let lay = layout(base, nodes.len(), sched.n_bufs);
            mem.grow(&mut store, lay.bytes.div_ceil(65536) as u64)
                .expect("grow");
            let init = inst
                .get_typed_func::<(i32, i32, f32), ()>(&store, "oj_init")
                .unwrap();
            for (i, n) in nodes.iter().enumerate() {
                let st = lay.states as i32 + (i * dsp::STATE_BYTES) as i32;
                init.call(&mut store, (n.kind, st, n.p)).unwrap();
            }
            let process = inst.get_typed_func(&store, "oj_process").unwrap();
            Wi {
                store,
                mem,
                process,
                lay,
            }
        }
    }

    impl Engine for Wi {
        fn name(&self) -> &'static str {
            "wasmi interpreter"
        }
        fn block(&mut self, sched: &Schedule) {
            let bufs = self.lay.bufs as i32;
            let states = self.lay.states as i32;
            let silent = sched.n_bufs as u32;
            let at =
                |b: u32| bufs + (if b == NONE { silent } else { b } as i32) * (BLOCK * 4) as i32;
            for s in &sched.steps {
                let st = states + s.node as i32 * dsp::STATE_BYTES as i32;
                self.process
                    .call(
                        &mut self.store,
                        (s.kind, st, at(s.in0), at(s.in1), at(s.out), BLOCK as i32),
                    )
                    .unwrap();
            }
        }
        fn output(&mut self, sched: &Schedule) -> Vec<f32> {
            let o = self.lay.bufs as usize + sched.out_buf as usize * BLOCK * 4;
            let mut v = vec![0f32; BLOCK];
            as_bytes_mut(&mut v).copy_from_slice(&self.mem.data(&self.store)[o..o + BLOCK * 4]);
            v
        }
    }
}

fn as_bytes(s: &[f32]) -> &[u8] {
    unsafe { std::slice::from_raw_parts(s.as_ptr() as *const u8, s.len() * 4) }
}

fn as_bytes_mut(s: &mut [f32]) -> &mut [u8] {
    unsafe { std::slice::from_raw_parts_mut(s.as_mut_ptr() as *mut u8, s.len() * 4) }
}

// ---------------------------------------------------------- measurement ----

struct Stats {
    median: f64,
    p99: f64,
    p999: f64,
    max: f64,
}

fn measure(e: &mut dyn Engine, sched: &Schedule, warm: usize, blocks: usize) -> Stats {
    for _ in 0..warm {
        e.block(sched);
    }
    let mut t = Vec::with_capacity(blocks);
    for _ in 0..blocks {
        let s = Instant::now();
        e.block(sched);
        t.push(s.elapsed().as_secs_f64() * 1e6);
    }
    t.sort_by(|a, b| a.partial_cmp(b).unwrap());
    let q = |f: f64| t[((t.len() - 1) as f64 * f) as usize];
    Stats {
        median: q(0.5),
        p99: q(0.99),
        p999: q(0.999),
        max: q(1.0),
    }
}

fn rss_mb() -> f64 {
    let s = std::fs::read_to_string("/proc/self/status").unwrap_or_default();
    s.lines()
        .find(|l| l.starts_with("VmRSS:"))
        .and_then(|l| l.split_whitespace().nth(1))
        .and_then(|kb| kb.parse::<f64>().ok())
        .map_or(0.0, |kb| kb / 1024.0)
}

fn report(e: &mut dyn Engine, sched: &Schedule, n_nodes: usize, blocks: usize, reference: &[f32]) {
    let budget = BLOCK as f64 / SAMPLE_RATE * 1e6;
    let st = measure(e, sched, 200, blocks);
    let same = e
        .output(sched)
        .iter()
        .zip(reference)
        .all(|(a, b)| a.to_bits() == b.to_bits());
    println!(
        "| {} | {} | {:.0} | {:.0} | {:.0} | {:.0} | {:.0}% | {:.0} | {} |",
        e.name(),
        n_nodes,
        st.median,
        st.p99,
        st.p999,
        st.max,
        st.median / budget * 100.0,
        st.median * 1000.0 / n_nodes as f64,
        if same { "yes" } else { "NO" },
    );
}

/// Path of the plugin source and the wasm module built from it.
fn kinds_dir() -> std::path::PathBuf {
    std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("kinds")
}

/// Compile the plugin source to wasm with rustc alone. Returns the bytes and
/// how long the compiler took.
fn build_plugin(src: &std::path::Path, out: &std::path::Path) -> (Vec<u8>, Duration) {
    let t = Instant::now();
    let status = std::process::Command::new("rustc")
        .args([
            "--edition",
            "2021",
            "--target",
            "wasm32-unknown-unknown",
            "--crate-type",
            "cdylib",
        ])
        .args([
            "-C",
            "opt-level=3",
            "-C",
            "panic=abort",
            "-C",
            "strip=symbols",
        ])
        .arg("-o")
        .arg(out)
        .arg(src)
        .status()
        .expect("rustc not found");
    assert!(status.success(), "plugin failed to compile");
    let took = t.elapsed();
    (std::fs::read(out).unwrap(), took)
}

fn bench(sizes: &[usize], blocks: usize, which: &str) {
    let dir = kinds_dir();
    let out = std::env::temp_dir().join("oj-spike-dsp.wasm");
    let (wasm, took) = build_plugin(&dir.join("dsp_wasm.rs"), &out);
    println!(
        "plugin: {} bytes of wasm, compiled by rustc in {:.2} s\n",
        wasm.len(),
        took.as_secs_f64()
    );
    let budget = BLOCK as f64 / SAMPLE_RATE * 1e6;
    println!("block = {BLOCK} frames at 48 kHz, so one block must finish inside {budget:.0} microseconds\n");
    println!("| engine | nodes | median us | p99 us | p99.9 us | max us | median share of block | ns per node | bit-identical |");
    println!("|---|---|---|---|---|---|---|---|---|");
    for &n in sizes {
        let nodes = build_graph(n / 10);
        let t = Instant::now();
        let sched = compile(&nodes);
        let compile_us = t.elapsed().as_secs_f64() * 1e6;
        // Reference output: the native engine after the same number of blocks.
        let mut reference = Native::new(&nodes, &sched);
        for _ in 0..200 + blocks {
            reference.block(&sched);
        }
        let reference_out = reference.output(&sched);

        if which == "all" || which == "native" {
            let mut e = Native::new(&nodes, &sched);
            report(&mut e, &sched, nodes.len(), blocks, &reference_out);
        }
        #[cfg(feature = "wt")]
        if which == "all" || which == "wasmtime" {
            let engine = wasmtime::Engine::default();
            let module = wasmtime::Module::new(&engine, &wasm).unwrap();
            let mut e = wt::Wt::new(&engine, &module, &nodes, &sched, false);
            report(&mut e, &sched, nodes.len(), blocks, &reference_out);
            let mut e = wt::Wt::new(&engine, &module, &nodes, &sched, true);
            report(&mut e, &sched, nodes.len(), blocks, &reference_out);
        }
        #[cfg(feature = "wi")]
        if which == "all" || which == "wasmi" {
            let mut e = wi::Wi::new(&wasm, &nodes, &sched);
            report(&mut e, &sched, nodes.len(), blocks, &reference_out);
        }
        eprintln!(
            "  ({} nodes: compiled to a schedule in {:.0} us, {} audio buffers, process RSS {:.0} MB)",
            nodes.len(),
            compile_us,
            sched.n_bufs,
            rss_mb()
        );
    }
}

/// Edit the plugin source, rebuild it, and swap it into a running graph
/// without losing node state. Prints the time of each phase.
#[cfg(feature = "wt")]
fn reload(n: usize, rounds: usize) {
    let dir = kinds_dir();
    let tmp = std::env::temp_dir().join("oj-spike-reload");
    std::fs::create_dir_all(&tmp).unwrap();
    let nodes = build_graph(n / 10);
    let sched = compile(&nodes);
    let engine = wasmtime::Engine::default();
    let (wasm, _) = build_plugin(&dir.join("dsp_wasm.rs"), &tmp.join("dsp.wasm"));
    let module = wasmtime::Module::new(&engine, &wasm).unwrap();
    let mut live = wt::Wt::new(&engine, &module, &nodes, &sched, false);
    // An uninterrupted native run is the reference for "the swap lost nothing".
    let mut reference = Native::new(&nodes, &sched);
    let rms = |e: &mut dyn Engine, blocks: usize| {
        let mut sum = 0f64;
        for _ in 0..blocks {
            e.block(&sched);
            sum += e
                .output(&sched)
                .iter()
                .map(|x| (*x as f64) * (*x as f64))
                .sum::<f64>();
        }
        (sum / (blocks * BLOCK) as f64).sqrt()
    };
    println!(
        "graph of {} nodes running; output RMS {:.4}\n",
        nodes.len(),
        rms(&mut live, 2000)
    );
    rms(&mut reference, 2000);
    println!("| edit | rustc to wasm | wasmtime compile | instantiate and move state | total | output RMS after | note |");
    println!("|---|---|---|---|---|---|---|");
    let source = std::fs::read_to_string(dir.join("dsp_impl.rs")).unwrap();
    std::fs::copy(dir.join("dsp_wasm.rs"), tmp.join("dsp_wasm.rs")).unwrap();
    for round in 0..=rounds {
        // The edit an agent or a person would make: change the plugin's code.
        // Round 0 only adds a comment, to prove the swap itself changes nothing.
        let trim = 1.0 - round as f32 * 0.1;
        let edited = if round == 0 {
            format!("{source}\n// touched\n")
        } else {
            source.replace(
                "pub const GAIN_TRIM: f32 = 1.0;",
                &format!("pub const GAIN_TRIM: f32 = {trim:?};"),
            )
        };
        assert_ne!(edited, source, "edit marker not found");
        let total = Instant::now();
        std::fs::write(tmp.join("dsp_impl.rs"), edited).unwrap();
        let (wasm, t_rustc) = build_plugin(&tmp.join("dsp_wasm.rs"), &tmp.join("dsp.wasm"));
        let t = Instant::now();
        let module = wasmtime::Module::new(&engine, &wasm).unwrap();
        let t_jit = t.elapsed();
        let t = Instant::now();
        let mut next = wt::Wt::new(&engine, &module, &nodes, &sched, false);
        // Carry every node's state and the buffer pool across, byte for byte.
        let from = live.lay.states as usize;
        let len = live.lay.bytes;
        let old = live.mem.data(&live.store)[from..from + len].to_vec();
        let to = next.lay.states as usize;
        next.mem.data_mut(&mut next.store)[to..to + len].copy_from_slice(&old);
        let t_swap = t.elapsed();
        live = next; // the swap: the next block runs the new code
        let total = total.elapsed();
        let after = rms(&mut live, 2000);
        let note = if round == 0 {
            rms(&mut reference, 2000);
            let same = live
                .output(&sched)
                .iter()
                .zip(reference.output(&sched))
                .all(|(a, b)| a.to_bits() == b.to_bits());
            if same {
                "bit-identical to an uninterrupted run"
            } else {
                "STATE LOST"
            }
        } else {
            "quieter, as edited"
        };
        let label = if round == 0 {
            "comment only".to_string()
        } else {
            format!("gain trim {trim:.1}")
        };
        println!(
            "| {label} | {:.2} s | {:.1} ms | {:.2} ms | {:.2} s | {after:.4} | {note} |",
            t_rustc.as_secs_f64(),
            t_jit.as_secs_f64() * 1e3,
            t_swap.as_secs_f64() * 1e3,
            total.as_secs_f64(),
        );
    }
}

/// Time the graph compiler alone on large random graphs.
fn compile_bench() {
    println!("| nodes | edges | compile us | audio buffers |");
    println!("|---|---|---|---|");
    for n in [1_000usize, 10_000, 100_000] {
        let mut seed = 0x2545F4914F6CDD1Du64;
        let mut rnd = |m: usize| {
            seed ^= seed << 13;
            seed ^= seed >> 7;
            seed ^= seed << 17;
            (seed % m as u64) as usize
        };
        let mut nodes = Vec::with_capacity(n);
        let mut edges = 0;
        for i in 0..n {
            let ins = match (i, rnd(4)) {
                (0..=7, _) | (_, 0) => vec![],
                (_, 1) | (_, 2) => vec![i - 1 - rnd(i.min(64))],
                _ => vec![i - 1 - rnd(i.min(64)), i - 1 - rnd(i.min(64))],
            };
            edges += ins.len();
            let kind = match ins.len() {
                0 => dsp::OSC,
                1 => dsp::GAIN,
                _ => dsp::MIX,
            };
            nodes.push(Node { kind, p: 0.5, ins });
        }
        let mut best = f64::MAX;
        let mut bufs = 0;
        for _ in 0..20 {
            let t = Instant::now();
            let s = compile(&nodes);
            best = best.min(t.elapsed().as_secs_f64() * 1e6);
            bufs = s.n_bufs;
        }
        println!("| {n} | {edges} | {best:.0} | {bufs} |");
    }
}

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    match args.first().map(String::as_str) {
        Some("bench") => {
            let which = args.get(1).map_or("all", String::as_str);
            let blocks = args.get(2).and_then(|s| s.parse().ok()).unwrap_or(20_000);
            bench(&[1_000, 5_000], blocks, which);
        }
        #[cfg(feature = "wt")]
        Some("reload") => reload(1_000, 4),
        Some("compile") => compile_bench(),
        _ => eprintln!(
            "usage: core-spike bench [all|native|wasmtime|wasmi] [blocks] | reload | compile"
        ),
    }
}
