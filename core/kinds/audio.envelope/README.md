# audio.envelope

Follows how loud a stream is and publishes it as a value. This is the converter from sound to anything a number can drive: a filter, a light, a picture.

- `level` rises at the `attack` time and falls at the `release` time. It updates once per block.
- It follows the peak of the wave, so a full-level sine settles near 1.

```
node drum  audio.saw freq=55
node env   audio.envelope release=0.3
node tone  audio.sine
node out   audio.out
wire drum.audio -> env.audio
wire env.level  -> tone.level
wire tone.audio -> out.audio
```
