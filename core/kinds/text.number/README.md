# text.number

Writes a number as text, with `digits` places after the point.

- Use it to show a level, a tempo or a fader position, or to build a prompt from a control.

```
node lfo   ctl.lfo rate=0.5
node shown text.number digits=1
node say   ctl.print
wire lfo.value  -> shown.value
wire shown.text -> say.text
```
