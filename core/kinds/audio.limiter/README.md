# audio.limiter

Keeps a sound under `ceiling`. Below half the ceiling a sample passes exactly as it is; above that it is bent along a curve towards three quarters of the ceiling, which it approaches as the sample approaches the ceiling, and from the ceiling up it is held at the ceiling. So the curve steps by a quarter of the ceiling there: a sound that crosses the ceiling jumps, and a sound that only nears it is held under three quarters of it. A sample that is not a number, or is infinite, comes out as silence.

- It has no memory and no time constants: it shapes each sample on its own, so it adds no delay and no pumping. Driven hard it distorts, as a clipper does.
- Mono or stereo; each side is shaped on its own.
- If the kind fails, the sound passes through unchanged.

This is the curve the old app put on its master output (`soft_limit` in `ojcore-dsp`, ceiling 0.999). Put one in front of `audio.out` when several voices may add up past full level.

```
node a     audio.saw freq=110 level=1
node b     audio.saw freq=165 level=1
node sum   audio.mix
node safe  audio.limiter
node out   audio.out
wire a.audio    -> sum.a
wire b.audio    -> sum.b
wire sum.audio  -> safe.audio
wire safe.audio -> out.audio
```
