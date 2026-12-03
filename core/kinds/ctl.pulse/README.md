# ctl.pulse

A steady beat: one trigger every `1 / rate` seconds, placed on the exact frame.

- The first trigger is on the first frame.
- Changing `rate` takes effect after the tick that is already scheduled.
- At rates above about 40,000 Hz a block holds more ticks than an event list (64), and the extra ones are dropped.

```
node beat  ctl.pulse rate=4
node steps note.steps s1=57 s2=60 s3=64 s4=69
wire beat.tick -> steps.step
```
