# midi.in

Notes from MIDI controllers plugged into the computer. The host provides this kind; it has no `kind.rs`. It needs an `oj` built with the `midir` feature (`cargo build --release --features midir`; on Linux that needs `libasound2-dev`).

- `device` 0 takes every input. 1 and up take the input of that number in `oj devices`, which lists them by name. Pull one out and those after it move up, so a patch that should keep its controller says it by `name` instead: `name="MiniLab 3"` takes the open input of that name, letters' case aside, or else the first listed whose name holds it. A `name` wins over `device`; a name no open input has takes nothing until one comes.
- A controller plugged in while the patch is served is opened within half a second. One that is pulled out lets go of its keys, and the patch plays on.
- `channel` 0 takes every MIDI channel; 1 to 16 takes that one only.
- `notes` gives each note-on and note-off, on the frame it is heard at: one latency after it arrived. `bend` is the pitch bend, -1 to 1. `wheel` is the modulation wheel (controller 1), `sustain` the pedal (controller 64) as 0 or 1, and `control` the controller that `cc` names, each 0 to 1.
- `map` gives the outputs `k1` to `k8` (knobs), `f1` to `f4` (faders) and `p1` to `p8` (pads) a controller or a key each: `map="k1=74 k2=71 f1=82 p1=n36"`. `k1=74` makes `k1` the value of controller 74, from 0 to 1; `p1=n36` makes `p1` the velocity of key 36 while it is down, and 0 when it comes up. Entries are split by spaces, commas or semicolons; one that is not understood is left out, and an output the map does not name holds 0. A map is a device's preset: the canvas writes the MiniLab 3's when you add one. It obeys `channel`, as the other outputs do: a MiniLab's pads play on channel 10, so its preset keeps `channel` at 0.
- `bind <node>.<output>` (a request to a served patch, such as `oj tell song.oj bind keys.k3`) waits for the next controller moved or key pressed that the node hears, from a device or sent to it with `note`, and writes it into the node's `map` for that output: an op like any other, undone with the op that every client is told in `bound <node>.<output> <entry> <undo op>` (`bound keys.k3 21 set keys.map "k1=74"`). The answer is `binding <node>.<output>`. A node waits for one control at a time: asking for another output ends the wait before, and every client hears `unbound <node>.<output>` for it, as when `bind <node>.<output> off` takes the wait back or the map could not be written. A node inside a group is bound as the engine names it (`bind g/keys.k3`), and its map is written inside the group's kind, as `inside <kind> set keys.map ...`, undone the same way; that kind must be one this project may change. A node whose `map` or `channel` comes through a wire, or through a port of its group, is not bound into, and a wire made while it waits ends the wait. A page that leaves takes its waits along, and every client hears `unbound`; a client such as `oj tell` asks and leaves, and its wait stays. Controllers 120 to 127 are a channel's modes and are not bound.
- A client can play it too, as it plays a `keys.in`: `note <node> midi 90 3c 64` gives one message in hex as if a device sent it, through the same filters but `device`.
- A served patch only: a render gets no notes.

```
node keys  midi.in name="MiniLab 3" cc=74 map="k1=74 k2=71 p1=n36"
node synth audio.poly
node lp    audio.lowpass
node scale ctl.scale low=300 high=6000
node out   audio.out
wire keys.notes    -> synth.notes
wire keys.bend     -> synth.bend
wire keys.control  -> scale.value
wire scale.value   -> lp.cutoff
wire synth.audio   -> lp.audio
wire lp.audio      -> out.audio
```
