# ctl.subtract

Subtracts one value from another: `value` is `a - b`. Use it for the difference between two controls, or to turn a value around (`a=1` gives `1 - b`).

- It works on any numbers, not only 0..1. A result too large for a number stays at the largest one.

```
node lfo  ctl.lfo rate=0.5
node flip ctl.subtract a=1
wire lfo.value -> flip.b
```
