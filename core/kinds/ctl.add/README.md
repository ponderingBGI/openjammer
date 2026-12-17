# ctl.add

Adds two values: `value` is `a + b`. Use it to put an offset on a modulation, or to sum two controls into one input.

- It works on any numbers, not only 0..1. A sum too large for a number stays at the largest one.
- `ctl.scale` maps 0..1 onto a range. Use `ctl.add` when the value is not in 0..1, or when both parts move.

```
node lfo   ctl.lfo rate=0.5
node shift ctl.add b=0.25
wire lfo.value -> shift.a
```
