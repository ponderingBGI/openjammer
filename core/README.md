# Openjammer core

The engine of Openjammer. A patch is a text file of nodes and wires. Each node runs a kind, which is a small plugin compiled to WebAssembly and run in a sandbox. The `oj` command checks, edits and renders patches.

The design and the reasons for it: [Openjammer core: a new foundation](https://claude.ai/artifact/San2eThqRe9Wp85W38j5me).

## Try it

You need Rust with the `wasm32-unknown-unknown` target (the repo's `rust-toolchain.toml` installs both). `oj` builds kinds with the `rustc` on the path, or the one `OJ_RUSTC` names (see [In the desktop app](docs/canvas.md#in-the-desktop-app)).

```bash
cd core
cargo build --release
./target/release/oj check  examples/wobble.oj
./target/release/oj render examples/wobble.oj --seconds 4 --out wobble.wav
./target/release/oj bench 1000
```

The first run compiles each kind once (about 0.1 s each) and caches the result. Edit a `kind.rs` and only that kind is rebuilt on the next run. An installed app runs the shipped kinds from modules built ahead of time instead and needs no compiler (see [Kinds built ahead of time](docs/trust.md#kinds-built-ahead-of-time)).

## What is where

One file for each subject, so that two people seldom write in the same one:

- [A patch](docs/patch.md): the file a set is: nodes, wires and settings, where things lie on the canvas, merging two copies, freezing.
- [Kinds](docs/kinds.md): what a node is made of and how to write one: ports, colour, text, bytes, events, formats, the shipped kinds, the transport, clocks, limits.
- [Jobs and workers](docs/jobs.md): work that takes longer than a block: jobs, workers and `oj make`.
- [Pictures from models](docs/pictures.md): ComfyUI workflows as nodes, making pictures with a model, training sets.
- [Groups](docs/groups.md): a kind made of a patch, and making one from nodes.
- [The engine as a service](docs/service.md): the lines the page and the engine speak, earlier results, rendering to a file.
- [Live](docs/live.md): sound, video and playing while it runs, changing devices, a node on a device of its own.
- [Add-ons](docs/addons.md): folders of kinds that install by dropping them.
- [Plugins](docs/plugins.md): hosting CLAP, VST3 and AU.
- [The canvas](docs/canvas.md): what the page and the desktop app show.
- [The timeline: a song beside the patch](docs/timeline.md): tracks, clips, takes.
- [In the browser](docs/browser.md): the same engine in a page.
- [Trust](docs/trust.md): pinning kinds, written kinds, allowing a worker, kinds built ahead of time.

## What the engine guarantees

- A patch that does not compile never runs. `oj check` prints every problem at once, each naming the node and port.
- The work order is fixed at compile time and is the same on every machine: a patch renders to the same samples each time.
- Running a block allocates nothing.
- A running kind cannot reach outside its own memory. It has no imports: no files, no network, no clock. The one exception is a kind run by a worker, which you allow by name and version and which is confined on Linux to what its manifest asks for.
- Building a kind is confined on Linux. `oj` compiles `kind.rs` with the host's `rustc`, and on Linux 6.2 or newer that compiler runs under Landlock: it can read its own toolchain and the system's libraries, write only inside one build folder, and open no network socket, TCP or UDP (a seccomp filter closes them, since Landlock covers TCP alone). The compiler gets none of the caller's environment. `oj` also refuses source that names the macros that read files or the environment (`include_bytes!`, `env!` and their relatives), inline assembly or `mod`.
- Building a kind has limits. The compiler of a `kind.rs` may take 30 s; then it is stopped with every process it started (its process group, on Unix) and the build says `kind '<kind>' did not compile in 30 s`. On Linux the confined compiler, with the linker it starts, has 4096 MiB of address space (`RLIMIT_AS`, set by `oj __compile`); the largest shipped kind builds in 512 MiB. Elsewhere only the time limit holds: macOS does not enforce an address-space limit, and on Windows a limit of memory, and a stop that reaches the processes the compiler started, need a job object, which `oj` does not make yet (a stopped build there ends the helper, and the compiler it started may run on to its end).
- On macOS, Windows and Linux kernels older than 6.2 the compiler does not count as confined and you should rely only on that refusal. Linux 5.13 to 6.1 still applies the limits it has, but they cannot stop the compiler from emptying a file. `oj` prints a note when this happens. Build kinds from people you do not trust in a container there, or set `OJ_REQUIRE_SANDBOX=1` to make such a build fail. A program that uses the `oj` library directly must call `kinds::confine_builds_with` to get the confined compiler.
- A kind that panics, runs past its time limit or asks for more memory than it may use is stopped, and each of its outputs does what its port says: hold, zero or bypass. The rest of the patch keeps running and `oj render` reports the fault.
- A value input is clamped to the range in `kind.oj` before the kind sees it. An output that is not a finite number becomes 0, in a colour and in a trigger too. A text that is not valid UTF-8 is repaired before anything reads it, and a kind that publishes a picture whose size does not match its pixels is silenced.

## Speed

`oj bench 1000` runs 1,000 nodes with every kind in its own sandboxed module. On a shared 2.3 GHz cloud Xeon a block of 64 frames at 48 kHz takes a median of about 130 µs, which is 10% of the 1,333 µs the block allows (130 ns per node). The slowest block in a run varies on that shared machine and has not been measured on real audio hardware.

A kind's Rust is compiled with WebAssembly's vector instructions, so a plain loop over whole slices works on four samples at a time: `for (out, x) in output.iter_mut().zip(input)`. Indexing (`input[i]`) checks a bound for each sample and keeps the compiler from doing that. So does carrying a value from one sample to the next; a kind whose value is at rest can take a plain loop for that block, as `audio.gain` does.

An instrument asks first whether it has anything to do: with no events in the block and no voice sounding, it fills its output with silence and returns, before it reads its other inputs. In a large set most instruments wait most of the time. On a shared 4-core cloud machine, 100 `audio.sampler` nodes that hold samples and play nothing took about half of one core without that, and take about 3% with it.

## Layout

| Path | What |
|---|---|
| `oj-core/` | patch, ops, kind manifests, compiler, executor, clock timing, where a run lies in a kind's memory, merge rules, layout rules. `no_std`, no dependencies, no `unsafe` |
| `oj/` | the `oj` command: kind discovery and build, the WebAssembly sandbox, the service, its socket and its WebSocket door, live sound, notes played live and MIDI devices, the merge log, the layout file, stored bytes, pins and the trust mode, WAV, FLAC and PNG output, and renders a served patch asks for |
| `oj/host/` | the manifests and READMEs of host kinds that have them (`keys.in`, `midi.in`), and the READMEs of `ctl.transport` and `audio.player` |
| `kinds/` | the shipped kinds |
| `addons/` | the add-ons they belong to (see [Add-ons](docs/addons.md)) |
| `examples/` | patches that the tests render |
| `oj-comfy/` | ComfyUI workflows: read as they are saved, their sockets found, and the prompt for a run made |
| `oj-sound/` | reads sound files, MP3 to FLAC, for the song's tracks and the player, on the desktop and in a page |
| `oj-player/` | `audio.player`: a song or a loop in time with the transport, its beat, its drawing and its time-stretch, run by `oj` and by `oj-web`. `stretch.rs` and `attacks.rs` use nothing but `core`, so a kind can stretch with them (`audio.looper` does). Its manifest is `oj-player/kind.oj` |
| `oj-transport/` | the transport, `ctl.transport`: tempo maps and the playhead, run by `oj` and by `oj-web`. Its manifest is `oj-transport/kind.oj` |
| `oj-group/` | groups: nodes made a kind made of a patch, taken apart, and changed inside, used by `oj` and by `oj-web` |
| `oj-notes/` | notes played live, `keys.in` and `midi.in`: notes and controllers due on their frames and a `midi.in`'s map, run by `oj` and by `oj-web` |
| `oj-wire/` | the shared memory between the engine and a plugin host, and the only unsafe code of the plugin path |
| `oj-plughost/` | `oj-plughost`, the process plugins run in: it scans one plugin file, or hosts plugins for an engine, through `oj-hosting` |
| `oj-video/` | `oj-video`, the process a node of live video runs in: it takes frames from a camera or another program, or gives them to other programs (PipeWire on Linux) |
| `oj-link/` | `oj-link`, the process that speaks Ableton Link, so that the transport plays in time with other programs (see [In time with other programs](docs/live.md#in-time-with-other-programs)) |
| `oj-hosting/` | the plugin host itself: scanning, loading and running CLAP plugins (`clap-host`), and VST3 and AU through the bundled JUCE host (`juce`, which `oj-plughost`'s `juce` feature turns on). |
| `oj-hosting-probes/` | deliberately unusual CLAP plugins that `oj-hosting`'s conformance and robustness tests host |
| `oj-plugtest/` | the CLAP plugins the tests host: a gain, a tone, one that crashes and one that is slow |
| `oj-web/` | the core for the browser: one WebAssembly module that edits, checks, lays out, merges and runs a patch |
| `canvas/` | the canvas: a page of plain files that the engine hands out, and its fonts with their licences |
| `SKILL.md` | the same guide written for coding agents |
| `skills/` | guides for coding agents on one subject each: `comfyui` for working with the person's ComfyUI, `picture-codex` and `picture-banana` for making them with Codex and with the Antigravity CLI, `picture-openai` for an images API |

`core/` is its own Cargo workspace, apart from the desktop app's.

## Not built yet

- Clocks on their own threads, and jobs in the sandbox that run beside the patch instead of holding it up (a worker's job does, in a served patch). A served patch reads an earlier result's picture back on the engine's thread for the first `pixels <hash>` of it, and a finished worker job's outputs are checked and put in the shared results there: a few milliseconds for a picture of six megapixels, not measured against a sound card yet. `oj make` writes PNG files without compression, as `oj render` does.
- In playing: MIDI output, MIDI 2.0 devices with their own 16-bit velocities, per-note expression (MPE), aftertouch, and a bend for each channel (`bend` is the last bend of any channel the node takes). Notes in a page that runs the module without an engine. MIDI devices have been tested with virtual devices only, not yet with a controller.
- Stereo versions of the older shipped filters, and more than two channels at `audio.out`. Picture formats other than 8-bit sRGB, colour profiles, picture files other than PNG and JPEG (and PNG files of fewer than 8 bits or interlaced), and reading video files. PNG files a render writes are not compressed (a result kept with `results keep` is). A picture is copied into a kind's memory when it changes and out again when one is made; that copy is the sandbox's cost per megapixel and has not been measured yet.
- On the canvas: what is listed under "The canvas". In live sound: a choice of channels on the output card, more than one sound input at once (every `audio.in` hears the one input the service opened), resampling (an input runs at the patch's rate or is refused), and compiling a new kind's module off the engine thread, so that adding a kind cannot be heard. A served patch with live sound, in and out, and a node on a device of its own, has been tested on the null devices and files only, not yet on a sound card.
- Confining a worker on macOS and Windows, and limiting a worker's network to the host it names. `picture.comfyui` and `picture.openai` are tested against fakes only. Your ComfyUI workflows as nodes were tried on a real ComfyUI 0.50 on Linux with pictures; sound and video outputs, `https` addresses and a ComfyUI on macOS or Windows were not.
- Signed kinds. Kinds built to native code: measured and left out, see "Freezing a patch".
- In plugins: an editor embedded in the canvas rather than floating, and remembering a window's place per node, presets as a list, VST3 and AU in the default developer build (the installers have them; see VST3 and AU), a plugin's own preset change reported back as values where the plugin does not tell its host (Dexed's program does not, so a restored state's sound is covered by the patch's port values), ramps of parameters a plugin has no port for (`more` values jump), sidechains and more than one audio port a side, a search over a plugin's parameters by more than name, the plugin picker of the canvas, a host per instance rather than per file, pinning a plugin with the patch (a grant is this computer's), and confining the host on macOS and Windows. A served patch that saves a plugin's state, or opens a plugin it did not use yet, holds the engine while it does (a few milliseconds for the test plugins). CLAP plugins have been tested with the test plugins in `oj-plugtest` only; VST3 with Dexed 0.9.8, Surge XT 1.3.4 (and its Effects) and ChowKick 1.2.0 on Linux; AU not at all.
- Hardware drivers.
- In rendering: a stretch of the song between two locations, normalising, metadata (a title, an ISRC) in the file, linear prediction and stereo decorrelation in FLAC (it is about half a WAV, where a full encoder gets a little more), and a lower priority for the render's thread than the engine's.
- In the transport: punch in and out, a declick on stop and on a jump (the old engine's), swing, and `transport` requests to a page that runs the module (a page runs the transport, but has no requests for it yet). A tempo map's glides are straight in beats per frame against beats, as in the old engine; other curves are not built.
- Changing a kind's `State` layout resets that kind's nodes; there is no migration.
- Stored bytes: a kind reads a whole blob from its own memory, so a large one counts in full against the kind's limit. A read-only view handed over in pieces, so that a 1 GB soundfont needs only the part that plays, would need an import and is not built. A page fetches bytes for itself; the module does not ask for them.

## The name

This command keeps the name `oj` (decided 29 November 2026). The repo's developer tool is also called `oj` today (`bun run oj`, in `scripts/oj`) and gets a new name before this command is installed on a shell path. Until then the two never meet: one runs through `bun run`, the other from `core/target`.

## Tests

```bash
cargo fmt --all -- --check
cargo clippy --workspace --all-targets -- -D warnings
cargo test --workspace
```

`just core` runs all three from the repo root, and CI runs it when anything under `core/` changes.
