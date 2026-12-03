---
name: openjammer-core
description: Build, edit and verify Openjammer patches and kinds with the oj command. Use when asked to make or change a node graph, a patch file (.oj) or a kind (plugin) in the new core.
---

# Openjammer core for agents

A patch is a text file of ops. A kind is a folder of source that `oj` compiles and sandboxes. You edit files and run `oj`; nothing else holds state.

Build the command once: `cd core && cargo build --release`. It is then `core/target/release/oj`.

## The loop

1. `oj kinds --json` to see every kind, its ports, defaults, ranges and units. Do not guess port names.
2. Write or edit the patch.
3. `oj check <patch>`. It prints every problem at once and names the node and port. Fix all of them.
4. `oj render <patch> --seconds 2 --out out.wav`. Read the line it prints: a peak of 0 means silence. If a kind crashed or hung, the command exits non-zero and names the silenced node.

To check numbers instead of sound, add a `ctl.probe` node, wire up to four value outputs into `a` to `d`, and run `oj render <patch> --values out.csv`. It writes one row per reading (`seconds,node,a,b,c,d`), `rate` times a second.

## Editing a patch

Prefer `oj op` for a single change. It refuses an op that would break the patch, leaves the file unchanged when it refuses, and prints the op that undoes the change.

```bash
oj op song.oj node lp audio.lowpass cutoff=800
oj op song.oj wire osc.audio '->' lp.audio
oj op song.oj set lp.cutoff 1200
```

Quote `->` so the shell does not treat it as a redirect.

Writing the file directly is fine for a new patch or a large change. Run `oj check` after.

Ops: `node <id> <kind> [port=value ...]`, `del <id>`, `wire <a.out> -> <b.in>`, `unwire <b.in>`, `set <a.in> <value>`, `unset <a.in>`. `#` starts a comment.

Rules the compiler enforces:

- An input takes one wire. To combine two sources, add a mix node.
- A wire joins two ports of the same flow (`stream`, `value` or `event`) and the same type. Put a converter kind between them (`audio.envelope` turns a stream into a value). `oj kinds` shows a stream port as `name~`, a value as `name=default` and an event as `name!type`.
- No feedback loops.
- You never choose a clock. `oj check <patch> --clocks` shows which clock runs each node: a node with a stream or event port is on the audio clock, and a node that only feeds a `ctl.probe` runs at the probe's rate.
- A `set` must be inside the port's range.
- Sound reaches the output only through a node of kind `audio.out`.

## Writing a kind

Create `kinds/<id>/` beside your patch with `kind.oj`, `kind.rs` and `README.md`. All three are required and the folder name is the kind id. Copy a shipped kind from `core/kinds/` as a start. A kind beside the patch overrides a shipped kind of the same id.

- `kind.oj` declares ports: `in <name> stream`, `in <name> value default= min= max= unit=`, `in <name> event note|trigger`, and the same with `out`.
- `kind.rs` defines `pub struct State` and `pub fn process(state: &mut State, p: &Ports)`. Use the generated `IN_<NAME>` and `OUT_<NAME>` constants with `p.input`, `p.output`, `p.value` and `p.set`. `p.frames`, `p.sample_rate` and `p.seconds()` describe the block. On a clock of its own, a node first runs once with `p.frames` at 0, before time starts.
- Events: `p.events(IN_X)` is the block's events in frame order and `p.emit(OUT_X, event)` adds one (at most 64 per output per block). Build them with `Event::trigger(frame, value)`, `Event::note_on(frame, key, velocity)` and `Event::note_off(frame, key)`; read them with `event.frame`, `event.value()` and `event.note()`. `key_hz(key)` gives a note's frequency. Apply each event on its own frame while you walk the block, as `core/kinds/audio.pluck/kind.rs` does.
- `State` starts as zero bytes. Keep only plain numbers and arrays in it.
- There is no standard library, no allocation, no files, no network and no clock. `kind.rs` is one file: `mod`, `include!`, `include_str!`, `include_bytes!`, `env!`, `option_env!` and inline assembly are refused, even inside a comment. Helpers available: `sine(turns)`, `abs(x)`, `smoothing(seconds, sample_rate)`, `key_hz(key)`.
- A panic or an endless loop silences that node and is reported by `oj render`; it does not stop the patch.

`oj check` reads only `kind.oj`. `kind.rs` is compiled by `oj build` and `oj render`, which rebuild only the kinds whose files changed and print a compile error with the kind's folder. Run `oj build <patch>` after editing a `kind.rs`: naming the patch includes the `kinds/` folder beside it, which plain `oj build` does not see.

## Where things are

| Path | Edit it? |
|---|---|
| your patch and the `kinds/` folder beside it | yes |
| `~/.config/openjammer/kinds` | yes, for kinds shared by all your patches |
| `core/kinds` | only when changing a shipped kind for everyone |
| `core/kinds/.cache`, `core/target` | never, they are build output |

## Not available yet

MIDI devices, live audio output, live reload, image or video kinds, VST hosting and hardware drivers are designed but not built. Say so when a task needs one; do not fake it with a workaround.
