# ctl.scale

Maps a value from 0..1 onto `low`..`high`. Put it between a source such as an LFO, an envelope or a fader and an input with a different range.

- The input is clamped to 0..1 first. `low` may be above `high` to invert the motion.

```
node lfo   ctl.lfo
node sweep ctl.scale low=200 high=2400
wire lfo.value -> sweep.value
```
