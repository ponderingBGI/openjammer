# colour.hsv

Makes a colour from a hue, a saturation and a brightness, which is the easy way to sweep through colours.

- `hue` is in turns: 0 is red, 1/3 is green, 2/3 is blue, and 1 is red again. It wraps, so an LFO or a counter can drive it directly.
- `saturation` 0 is white, 1 is the pure colour. `value` is the brightness and may go above 1 for a light that can.

```
node sweep ctl.lfo rate=0.1
node shade colour.hsv
wire sweep.value -> shade.hue
```
