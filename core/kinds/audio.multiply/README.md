# audio.multiply

Multiplies two sounds sample by sample: `audio` is `a` times `b`.

- With a slow `b` that stays at or above zero, such as an envelope, it is a VCA: `b` sets how loud `a` is.
- With two tones it is ring modulation: the sum and the difference of their pitches, and neither pitch itself.
- An unwired input is silence, so with only `a` wired the output is silent. To scale a sound by a number, use `audio.gain`.

This is the old app's Multiplier node with its second input wired (`builtin.multiply`); its on-node number is `audio.gain` here.

```
node osc  audio.saw  freq=220 level=0.5
node mod  audio.sine freq=30  level=1
node ring audio.multiply
node out  audio.out
wire osc.audio  -> ring.a
wire mod.audio  -> ring.b
wire ring.audio -> out.audio
```
