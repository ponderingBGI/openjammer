# note.steps

A step sequencer with up to eight steps. Each trigger on `step` stops the note that is sounding and plays the next step's key.

- `s1` to `s8` are MIDI keys (60 is middle C). A step set to -1 is a rest.
- `length` is how many steps play before it starts again.
- Every step is a value input, so a step's key can be set, or wired to anything that outputs a number.

```
node beat  ctl.pulse rate=4
node steps note.steps s1=57 s2=60 s3=64 s4=-1 length=4
node voice audio.pluck
wire beat.tick   -> steps.step
wire steps.notes -> voice.notes
```
