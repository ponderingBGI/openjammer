# ctl.lfo

A slow sine that moves between 0 and 1, for sweeping any value input.

- It publishes one number per block. Follow it with `ctl.scale` to reach the range an input needs.
- At rates near the block rate (750 Hz at 64 frames) it turns into steps.

```
node lfo   ctl.lfo rate=0.5
node sweep ctl.scale low=200 high=2400
node lp    audio.lowpass
wire lfo.value   -> sweep.value
wire sweep.value -> lp.cutoff
```
