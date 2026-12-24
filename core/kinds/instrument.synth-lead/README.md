# instrument.synth-lead

A singing synth lead with a touch of echo. It plays one note at a time: keys that overlap slide into each other, and a note that is held begins to tremble.

```
node keys keys.in
node it   instrument.synth-lead
node out  audio.out

wire keys.notes -> it.notes
wire it.audio   -> out.audio
```

- It plays every key.
- `touch` is how much the strength of a key counts, `tone` makes it darker or brighter, `attack` is seconds more in which a note comes in, `release` makes notes die away faster or slower, and `room` is how much of the room is heard.
- It is a kind made of a patch: [`audio.synth`](../audio.synth/README.md), into [`audio.delay`](../audio.delay/README.md) and [`audio.reverb`](../audio.reverb/README.md).
