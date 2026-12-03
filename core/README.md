# Openjammer core

The new foundation, built beside the current app. A patch is a text file of nodes and wires. Each node runs a kind, which is a small plugin compiled to WebAssembly and run in a sandbox. The `oj` command checks, edits and renders patches.

The design and the reasons for it: [Openjammer core: a new foundation](https://claude.ai/artifact/San2eThqRe9Wp85W38j5me).

## Try it

You need Rust with the `wasm32-unknown-unknown` target (the repo's `rust-toolchain.toml` installs both).

```bash
cd core
cargo build --release
./target/release/oj check  examples/wobble.oj
./target/release/oj render examples/wobble.oj --seconds 4 --out wobble.wav
./target/release/oj bench 1000
```

The first run compiles each kind once (about 0.1 s each) and caches the result. Edit a `kind.rs` and only that kind is rebuilt on the next run.

## A patch

```
node lfo    ctl.lfo        rate=0.5
node sweep  ctl.scale      low=200 high=2400
node osc    audio.saw      freq=110 level=0.4
node lp     audio.lowpass
node out    audio.out

wire lfo.value   -> sweep.value
wire sweep.value -> lp.cutoff
wire osc.audio   -> lp.audio
wire lp.audio    -> out.audio
```

Every line is an op. The same six ops edit a patch and are the file format:

| Op | Meaning |
|---|---|
| `node <id> <kind> [port=value ...]` | add a node |
| `del <id>` | remove a node and its wires |
| `wire <a.out> -> <b.in>` | connect an output to an input (one wire per input) |
| `unwire <b.in>` | disconnect an input |
| `set <a.in> <value>` | give a value input a constant |
| `unset <a.in>` | return it to the kind's default |

A parameter is a value input. Wire something into it and it is modulated; leave it unwired and it holds its constant. There is no separate parameter system.

`oj op <patch> <op>` applies one op, appends it to the file only if the patch still compiles, and prints the op that undoes it:

```
$ oj op song.oj set lp.cutoff 800
applied: set lp.cutoff 800
undo:    unset lp.cutoff
$ oj op song.oj set osc.freq 99999
node 'osc': freq=99999 is outside 20..20000
the op was refused and the file is unchanged
```

`oj fmt <patch>` rewrites the file as the shortest op list that builds the same patch. It drops comments.

## A kind

A kind is a folder named after its id with three files. All three are required.

```
kinds/audio.lowpass/
  kind.oj      the ports
  kind.rs      the code
  README.md    what it does, what to watch for, one example patch
```

`kind.oj`:

```
kind audio.lowpass
in  audio  stream
in  cutoff value default=1000 min=20 max=20000 unit=Hz
out audio  stream
```

`kind.rs`:

```rust
/// The filter's last output sample.
pub struct State {
    last: f32,
}

pub fn process(state: &mut State, p: &Ports) {
    let w = 6.2831855 * p.value(IN_CUTOFF) / p.sample_rate;
    let k = w / (1.0 + w);
    for (out, sample) in p.output(OUT_AUDIO).iter_mut().zip(p.input(IN_AUDIO)) {
        state.last += k * (sample - state.last);
        *out = state.last;
    }
}
```

`oj` generates the `IN_*` and `OUT_*` constants from `kind.oj` and supplies `Ports` (`oj/src/kind_prelude.rs`). `State` starts as all zero bytes and is one per node.

### Ports: flow and type

A port line is `in|out <name> <flow> [<type>] [key=value ...]`.

| Flow | What moves | Types |
|---|---|---|
| `stream` | one sample per frame | `audio` (the default) |
| `value` | one number per block; the latest wins | `number` (the default) |
| `event` | things that happen on an exact frame of the block | `note`, `trigger` (name one) |

A wire joins two ports of the same flow and the same type. Anything else needs a converter kind between them, and `oj check` says so.

### Events

An event port carries a list of events per block, in frame order. A `trigger` means "now" and carries one number. A `note` is a MIDI 2.0 channel voice message, so a note has 16-bit velocity.

```
kind note.steps
in  step  event trigger
in  s1    value default=60 min=-1 max=127
out notes event note
```

```rust
for trigger in p.events(IN_STEP) {
    let frame = trigger.frame as usize;
    p.emit(OUT_NOTES, Event::note_on(frame, 60, 0.8));
}
```

`p.events(port)` reads an input and `p.emit(port, event)` writes an output. `Event::trigger`, `Event::note_on` and `Event::note_off` build events, `event.value()` and `event.note()` read them, and `key_hz(key)` turns a MIDI key into a frequency. A kind that plays notes walks its frames and applies each event on its own frame (`kinds/audio.pluck/kind.rs` shows how), so timing does not depend on the block size.

One output holds at most 64 events per block; `emit` returns `false` for the ones that do not fit. An event whose frame is past the end of the block is moved to the block's last frame. An event list starts every block empty, so a kind that fails emits nothing.

### Clocks

A clock decides when a node runs. The compiler picks each node's clock; a patch never names one.

- A node with a stream or an event port runs on the **audio clock**, once per block.
- A kind whose manifest says `clock own` makes every node of it a clock of its own, ticked by the host at the rate on its first input. Lighting universes and displays will be kinds like this. Such a kind has value ports only.
- Any other node runs on the clock of the nodes that read it. If they are on different clocks, or nothing reads it, it runs on the audio clock.

Only values cross between clocks, and the reader sees the latest one. So a slow clock can follow something on the audio clock with one wire and no converter. On a clock of its own a kind's `p.frames` is the number of audio frames until its next tick, as a block's is, which keeps `p.seconds()` right. Before time starts, every node on such a clock runs once with `p.frames` at 0, so its values exist before anything reads them.

`ctl.probe` is a host kind with its own clock: it reads four numbers `rate` times a second, and `oj render --values FILE.csv` writes what it read. `oj check <patch> --clocks` lists the clock of every node. `examples/follow.oj` reads a level from the audio clock and a sweep that runs on the probe's clock.

One thread runs every clock today, in time order: ticks that are due at the same moment run with a clock that another reads from first. Clocks on their own threads arrive with live output.

Kinds are looked up in this order, and the first folder that has a kind wins, so a patch can override a shipped kind by copying its folder:

1. `kinds/` beside the patch
2. `--kinds DIR`
3. `$OJ_KINDS`
4. `~/.config/openjammer/kinds`
5. the shipped `core/kinds`

`oj kinds` lists every kind with its ports, ranges and where it was found; `oj kinds --json` prints the same for programs.

## What the engine guarantees

- A patch that does not compile never runs. `oj check` prints every problem at once, each naming the node and port.
- The work order is fixed at compile time and is the same on every machine: a patch renders to the same samples each time.
- Running a block allocates nothing.
- A running kind cannot reach outside its own memory. It has no imports: no files, no network, no clock.
- Building a kind is confined on Linux. `oj` compiles `kind.rs` with the host's `rustc`, and on Linux 6.2 or newer that compiler runs under Landlock: it can read its own toolchain and the system's libraries, write only inside one build folder, and (from Linux 6.7) open no TCP connection. Landlock does not cover UDP, so the compiler can still send UDP packets; run the build in a container without a network if that matters to you. The compiler gets none of the caller's environment. `oj` also refuses source that names the macros that read files or the environment (`include_bytes!`, `env!` and their relatives), inline assembly or `mod`.
- On macOS, Windows and Linux kernels older than 6.2 the compiler does not count as confined and you should rely only on that refusal. Linux 5.13 to 6.1 still applies the limits it has, but they cannot stop the compiler from emptying a file. `oj` prints a note when this happens. Build kinds from people you do not trust in a container there, or set `OJ_REQUIRE_SANDBOX=1` to make such a build fail. A program that uses the `oj` library directly must call `kinds::confine_builds_with` to get the confined compiler.
- A kind that panics, or runs past its time limit, is stopped and outputs silence. The rest of the patch keeps running and `oj render` reports the fault.
- A value input is clamped to the range in `kind.oj` before the kind sees it. An output that is not a finite number becomes 0.

## Speed

`oj bench 1000` runs 1,000 nodes with every kind in its own sandboxed module. On a shared 2.3 GHz cloud Xeon a block of 64 frames at 48 kHz takes a median of about 130 µs, which is 10% of the 1,333 µs the block allows (130 ns per node). The slowest block in a run varies on that shared machine and has not been measured on real audio hardware.

## Layout

| Path | What |
|---|---|
| `oj-core/` | patch, ops, kind manifests, compiler, executor. `no_std`, no dependencies, no `unsafe` |
| `oj/` | the `oj` command: kind discovery and build, the WebAssembly sandbox, WAV output |
| `kinds/` | the shipped kinds |
| `examples/` | patches that the tests render |
| `SKILL.md` | the same guide written for coding agents |

`core/` is its own Cargo workspace, so the current app's build does not change.

## Not built yet

- Clocks on their own threads, job kinds, and MIDI devices as a source of notes.
- Value types other than a number (text, colour, picture).
- Live audio output, live reload on save and the ops socket that a canvas or agent connects to. Edits go through the file today.
- A patch used as a kind inside another patch.
- Job kinds with capabilities (image generation, files, network).
- Plugin hosting (VST, CLAP) and hardware drivers.
- Changing a kind's `State` layout resets that kind's nodes; there is no migration.

## The name

This command keeps the name `oj` (decided 29 November 2026). The repo's developer tool is also called `oj` today (`bun run oj`, in `scripts/oj`) and gets a new name before this command is installed on a shell path. Until then the two never meet: one runs through `bun run`, the other from `core/target`.

## Tests

```bash
cargo fmt --all -- --check
cargo clippy --workspace --all-targets -- -D warnings
cargo test --workspace
```

`just core` runs all three from the repo root, and CI runs it when anything under `core/` changes.
