# colour.mix

Fades from colour `a` to colour `b`: `mix` 0 is all `a`, 1 is all `b`.

- A colour is red, green, blue and alpha in linear light, written `1,0.5,0` or `1,0.5,0,0.8`. Alpha is 1 when left out.
- Mixing in linear light is how real light adds, so a fade between two lamps looks even.

```
node fade  colour.mix a=1,0,0 b=0,0,1
node sweep ctl.lfo rate=0.2
wire sweep.value -> fade.mix
```
