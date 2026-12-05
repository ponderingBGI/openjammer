# ctl.multiply

Multiplies two values: `value` is `a * b`. Use it to scale a modulation by a depth that moves too, such as an LFO by an envelope.

- `b` is 1 unless set or wired, so the kind passes `a` on untouched.
- It works on any numbers, not only 0..1. A product too large for a number stays at the largest one.
- To multiply sound, use `audio.gain`.

```
node lfo   ctl.lfo rate=4
node slow  ctl.lfo rate=0.25
node depth ctl.multiply
wire lfo.value  -> depth.a
wire slow.value -> depth.b
```
