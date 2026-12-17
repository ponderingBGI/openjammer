# colour.split

Takes a colour apart into four numbers: `red`, `green`, `blue` and `alpha`.

- Use it to drive something that takes numbers from a colour, such as the channels of a lamp or the level of a sound.

```
node shade colour.hsv hue=0.6
node parts colour.split
node look  ctl.probe
wire shade.colour -> parts.colour
wire parts.red    -> look.a
wire parts.blue   -> look.b
```
