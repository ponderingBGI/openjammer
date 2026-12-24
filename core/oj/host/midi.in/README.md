# midi.in

Notes from MIDI controllers plugged into the computer. The host provides this kind; it has no `kind.rs`. It needs an `oj` built with the `midir` feature (`cargo build --release --features midir`; on Linux that needs `libasound2-dev`).

- `device` 0 takes every input. 1 and up take the input of that number in `oj devices`, which lists them by name. Pull one out and those after it move up, so a patch that should keep its controller says it by `name` instead: `name="MiniLab 3"` takes the open input of that name, letters' case aside, or else one whose name holds it. Many controllers have several ports of nearly one name: of those it takes the one that is played from (`Minilab3 MIDI`, not `Minilab3 DIN THRU` or `Minilab3 ALV`), and of several such the first listed. A `name` wins over `device`; a name no open input has takes nothing until one comes.
- A controller plugged in while the patch is served is opened within half a second. One that is pulled out lets go of its keys, and the patch plays on.
- `channel` 0 takes every MIDI channel; 1 to 16 takes that one only.
- `notes` gives each note-on and note-off, on the frame it is heard at: one latency after it arrived. `bend` is the pitch bend, -1 to 1. `wheel` is the modulation wheel (controller 1), `sustain` the pedal (controller 64) as 0 or 1, and `control` the controller that `cc` names, each 0 to 1.
- `pads` gives the notes of channel 10, where drum pads send, once it is wired; `notes` then gives the others. Wired to nothing, the pads play what the keys play. A pad whose own output (`p1=n36`) is wired does that and plays no note at all. A keyboard set to send its keys on channel 10 plays the drums with them.
- `map` gives the outputs `k1` to `k16` (knobs), `f1` to `f8` (faders), `p1` to `p16` (pads) and `b1` to `b8` (buttons) a control of the device each. Entries are split by spaces, commas or semicolons; one that is not understood is left out, and an output the map does not name holds 0. Only the controls that are wired need an entry, so a device may have more of them than there are outputs. It obeys `channel`, as the other outputs do.

| Entry | The output is |
|---|---|
| `k1=74` | controller 74, from 0 to 1 |
| `p1=n36` | the velocity of key 36 while it is down, else 0 |
| `f1=bend@3` | the pitch bend of channel 3, from 0 to 1: how some mixers send a motor fader |
| `k1=74@2` | controller 74 on channel 2 only |
| `f1=82\|14` | controller 82 or 14, whichever comes: one fader of a device that sends another number in its other mode. `p1=n36\|44` is one pad of two banks |
| `p1=n41@10t` | a switch: each press changes it from 0 to 1 or back. A pad or a button on a mute |
| `k1=74r1` | an endless knob that sends 1 for a step up and 127 for one down; `r2` is 65 and 63, `r3` is 1 and 65. It turns on from where the value is and stops at the ends |
| `k1=74:200..8000` | the control over a range: 200 at one end, 8000 at the other |
| `k1=74:200..8000x` | the same by ratio, as pitch and time are heard: half way is 1265 |
| `k1=74:200..8000~440` | 440 until the control is first moved, so wiring a knob to a dial changes nothing until a hand turns it |

  A knob or a fader (`k` and `f`) that stands elsewhere than its output takes it along without a jump: its first message moves nothing, and from there both reach the end of their way together. That is so after `~440`, after `note <node> put k1 440`, and after an automation lane has moved what the knob turns. A pad and a button (`p` and `b`) give what they say at once.

  The parts go together in this order: `k1=74|86@2r1:200..8000x~440`, with a `t` where the `r1` is for a switch. A map that changes leaves the controls it kept where they stand.
- `does` names what a pad, a key or a button does outside the patch: `does="play=107 loop=n40@10"`, each entry a word and what is heard, as in `map`. The app runs `play`, `stop`, `loop`, `record`, `tap` and `click` ([docs/devices.md](../../../../docs/devices.md)); the engine only keeps a key named here from playing a note, and the pedal (`loop=64`) from holding any.
- A client can play it too, as it plays a `keys.in`: `note <node> midi 90 3c 64` gives one message in hex as if a device sent it, through the same filters but `device`.
- A served patch only: a render gets no notes.

```
node keys  midi.in name="MiniLab 3" map="k1=74:300..6000x~2000"
node synth audio.poly
node lp    audio.lowpass
node out   audio.out
wire keys.notes    -> synth.notes
wire keys.bend     -> synth.bend
wire keys.k1       -> lp.cutoff
wire synth.audio   -> lp.audio
wire lp.audio      -> out.audio
```
