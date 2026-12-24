# midi.out

Plays a synthesizer, a drum machine or another program over MIDI: notes, knobs, the pedal and the sound it is on, each sent when the sound made with it leaves the sound card. The host provides this kind; it has no `kind.rs`. Its sound comes back in through an `audio.in`.

- `name` is the machine, by the name of its port as `clock` lists them: `name="MicroFreak"` takes the output of that name, letters' case aside, or else the first whose name holds it. With no name nothing is sent. A machine that is pulled out is played again once it is back, and is then told its sound and its knobs anew.
- `channel` 1 to 16 is where it is sent; 0 sends each note on the channel it came in on, and all else on the first.
- `program` 1 to 128 chooses a sound of the machine, 0 leaves it as it is.
- `notes` takes what plays it: a `keys.in`, a `midi.in`, a sequencer, or a track of the timeline. A key that is struck again while it is down is let go first.
- `bend` is the pitch bend, -1 to 1, `wheel` the modulation wheel (controller 1) and `sustain` the pedal (controller 64), 0 to 1.
- `k1` to `k8` turn what `map` says, in the words of [`midi.in`](../midi.in/README.md): `map="k1=74 k2=71"` sends `k1` as controller 74, which many machines take for the cutoff, and `k2` as 71. `k1=74@3` goes to channel 3, `k1=bend@3` moves that channel's bend, and `k1=74:200..8000x` takes 200 to 8000 where 0 to 1 is meant. Each can be moved by a wire or by a lane of automation, and is sent when it moves, a hundred times a second at the most.
- A key does not hang: when the node goes, its machine or its channel changes, or the engine ends, what is down is let go, with the pedal and the bend.
- A served patch only: a render sends nothing. It needs an `oj` built with the `midir` feature, as `midi.in` does.

```
node keys  keys.in
node synth midi.out name="MicroFreak" channel=1 program=3 map="k1=74"
node turn  ctl.lfo rate=0.2
node back  audio.in
node out   audio.out
wire keys.notes   -> synth.notes
wire keys.bend    -> synth.bend
wire turn.value   -> synth.k1
wire back.audio   -> out.audio
```
