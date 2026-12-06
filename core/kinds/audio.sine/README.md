# audio.sine

A sine oscillator: one pure tone.

- `freq` sets the pitch and `level` the peak. Both are read once per block.
- The sine is an approximation within 0.1% of the true curve, so it carries faint harmonics.

```
node tone audio.sine freq=440
node out audio.out
wire tone.audio -> out.audio
```
