# The module of a kind

What the WebAssembly module of a kind exports. You do not write this by hand: `oj` makes it from `kind.rs` or `kind.sig`. How to write a kind: [core/docs/kinds.md, "A kind"](../core/docs/kinds.md#a-kind).

The module imports nothing. One that imports anything is refused.

| Export | Meaning |
|---|---|
| `memory` | the module's memory |
| `oj_state_bytes() -> i32` | how many bytes of state one node needs; the state starts as zeros |
| `oj_process(state: i32, table: i32, frames: i32, sample_rate: f32)` | one run of one node |
| `oj_kept(state: i32)` | optional: called with a state that is kept after an edit rebuilt the kind |
| `oj_sound(state: i32, number: i32) -> i32` | optional, from a kind with a `pub fn sound(state: &State, number: usize) -> Option<Sound>`: the address of six numbers that say where a sound the node holds lies, or 0 when it holds none of that number (from 0) |
| `oj_beats(state: i32, number: i32) -> f32` | optional, from a kind with a `pub fn beats(state: &State, number: usize) -> f32`: how many quarter notes that sound has, or 0 when that is not known. Its file says so, in an `acid` chunk behind the samples |

The six numbers are the address of the samples (32-bit floats, side by side for each frame), the frames, the channels, the first frame that holds sound, how many frames from there on do (round the end), and a mark that is another once the node changed the sound.

`state` and `table` are addresses in `memory`. The table is a row of 32-bit numbers: the address of each port, inputs first; then where the texts and pictures made in this run may start; then the channel count of each port. The Rust side of this is `Ports` in `core/oj/src/kind_prelude.rs`.

A page that runs the engine calls these exports itself: [core/docs/browser.md, "Running kinds in a page"](../core/docs/browser.md#running-kinds-in-a-page).

This is not a stable interface. A module is built for the `oj` that runs it.
