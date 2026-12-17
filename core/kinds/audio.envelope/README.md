# audio.envelope

Follows how loud a stream is and publishes it as a value. This is the converter from sound to anything a number can drive: a filter, a light, a picture.

- `level` rises at the `attack` time and falls at the `release` time. It updates once per block.
- With `release` much longer than `attack`, as in the defaults, it follows the peak of the wave, so a full-level sine settles near 1. With the two equal it averages the wave's height instead: about 0.64 over time for a full-level sine, moving up and down around that when the wave is slow compared with the two times.

```
node drum  audio.saw freq=55
node env   audio.envelope release=0.3
node tone  audio.sine
node out   audio.out
wire drum.audio -> env.audio
wire env.level  -> tone.level
wire tone.audio -> out.audio
```
