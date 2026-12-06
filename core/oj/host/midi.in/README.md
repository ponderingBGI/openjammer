# midi.in

Notes from MIDI controllers plugged into the computer. The host provides this kind; it has no `kind.rs`. It needs an `oj` built with the `midir` feature (`cargo build --release --features midir`; on Linux that needs `libasound2-dev`).

- `device` 0 takes every input. 1 and up take the input of that number in `oj devices`, which lists them by name.
- A controller plugged in while the patch is served is opened within half a second. One that is pulled out lets go of its keys, and the patch plays on.
- `channel` 0 takes every MIDI channel; 1 to 16 takes that one only.
- `notes` gives each note-on and note-off, on the frame it is heard at: one latency after it arrived. `bend` is the pitch bend, -1 to 1. `wheel` is the modulation wheel (controller 1), `sustain` the pedal (controller 64) as 0 or 1, and `control` the controller that `cc` names, each 0 to 1.
- A client can play it too, as it plays a `keys.in`: `note <node> midi 90 3c 64` gives one message in hex as if a device sent it, through the same filters but `device`.
- A served patch only: a render gets no notes.

```
node keys  midi.in device=1 cc=74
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
