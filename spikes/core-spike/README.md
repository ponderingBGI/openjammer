# Core spike

A measurement for the "new foundation" proposal, not the new core. It answers two
questions with numbers:

1. Can a graph of 1,000 or more plugin nodes run inside one audio block when the
   plugins are sandboxed WebAssembly?
2. How long is the loop from editing a plugin's source to the running graph
   using the new code, with no state lost?

## Run it

```bash
cd spikes/core-spike
cargo build --release
./target/release/core-spike bench      # 1,000 and 5,000 nodes on every engine
./target/release/core-spike reload     # edit, rebuild and swap a plugin live
./target/release/core-spike compile    # graph compiler alone, up to 100,000 nodes
```

It needs `rustc` with the `wasm32-unknown-unknown` target, which the repo's
`rust-toolchain.toml` already pins.

## What it does

- `kinds/dsp_impl.rs` holds four node kinds (oscillator, biquad, gain, mix). The
  same file is compiled into the host (the "native" engine) and into a wasm
  module (`kinds/dsp_wasm.rs`), so every engine can be checked bit for bit
  against native.
- The plugin has no imports, no allocator and no `std`. The host grows the
  module's memory and places node state and the buffer pool in it.
- `compile` sorts the graph and assigns buffers by liveness, so buffers are
  reused as soon as their last reader has run.
- `bench` times each 64-frame block and prints the median, p99, p99.9 and max.
- `reload` rewrites a constant in the plugin source, runs `rustc`, compiles the
  module in wasmtime, moves every node's state across and swaps. Its first round
  only adds a comment and must stay bit-identical to an uninterrupted run.

## Reading the numbers

One block of 64 frames at 48 kHz lasts 1,333 microseconds. The median and p99
say what the engine costs. The max column is mostly the operating system: the
spike runs at normal priority, so a preempted block shows up there. A real audio
thread runs at real-time priority.

The node kinds are small on purpose. The spike measures what the core adds per
node (the call, the sandbox boundary, the buffer handling), which is the part
the core owns.
