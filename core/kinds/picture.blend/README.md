# picture.blend

Fades from picture `a` to picture `b`: `mix` 0 is all `a`, 1 is all `b`.

- The result has the size of `a`. A `b` of another size is stretched to fit, taking the nearest pixel.
- The fade is done in linear light, so a half-way mix looks half-way.
- When only one picture is wired, it passes through.

```
node day   picture.fill colour=0.5,0.7,1
node night picture.fill colour=0,0,0.05
node fade  picture.blend
node sweep ctl.lfo rate=0.1
wire day.picture   -> fade.a
wire night.picture -> fade.b
wire sweep.value   -> fade.mix
```
