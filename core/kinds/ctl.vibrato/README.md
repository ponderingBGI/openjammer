# ctl.vibrato

The two wheels of a keyboard as one: what bends the pitch goes through as it is, and the modulation wheel adds a vibrato to it.

- `bend` takes the pitch wheel, `wheel` the modulation wheel. With the wheel down the bend comes out unchanged.
- `depth` is how far the vibrato goes with the wheel all the way up, as a part of the bend. At 0.25, on an instrument that bends by two semitones, that is half a semitone up and down.
- `rate` is how many times a second. It publishes one number per block.
- The shipped instruments have one inside, so their `wheel` input needs nothing more.

```
node box    midi.in
node hands  ctl.vibrato
node player audio.synth
wire box.notes  -> player.notes
wire box.bend   -> hands.bend
wire box.wheel  -> hands.wheel
wire hands.bend -> player.bend
```
