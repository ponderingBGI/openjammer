# ctl.pulse

A steady beat: one trigger every `1 / rate` seconds, placed on the exact frame.

- The first trigger is on the first frame.
- Changing `rate` takes effect after the tick that is already scheduled.
- An event list holds 64 events per block. With blocks longer than 64 ms at the top rate of 1,000 Hz, the extra ticks are dropped.

```
node beat  ctl.pulse rate=4
node steps note.steps s1=57 s2=60 s3=64 s4=69
wire beat.tick -> steps.step
```
