# ctl.trigger

Presses a button each time a number rises past a half: a pedal that goes down, a pad, a knob turned up, the top of a slow wave. It presses again once the number was under 0.4.

This is what stands on the cable when a number is put into a trigger's socket on the canvas; there it is no card.

```
node keys  keys.in
node press ctl.trigger
node loop  audio.looper
wire keys.sustain -> press.value
wire press.press  -> loop.record
```
