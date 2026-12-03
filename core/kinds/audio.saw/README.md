# audio.saw

A sawtooth oscillator: a bright, buzzy tone that filters shape well.

- `freq` sets the pitch and `level` the peak of the wave. Both are read once per block.
- The wave is not band-limited, so it aliases at high pitches.

```
node osc audio.saw freq=110 level=0.4
node out audio.out
wire osc.audio -> out.audio
```
