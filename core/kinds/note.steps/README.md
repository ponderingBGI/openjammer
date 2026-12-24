# note.steps

A step sequencer with up to eight steps, in time with the song. Each step stops the note that is sounding and plays its own key.

- `s1` to `s8` are MIDI keys (60 is middle C). A step set to -1 is a rest.
- `length` is how many steps play before it starts again, and `velocity` how hard they are played.
- `beats` is the length of a step when it keeps time with the song: 0.25 is a sixteenth note, 0.5 an eighth. At 0, the default, only `step` moves it.
- `swing` makes every second step late, and so the pairs uneven: 0 is straight, 0.67 the swing of three (the first of a pair is twice as long as the second), 1 is dotted. It counts from the start of the song, and needs `beats`.
- `playing`, `position` and `bpm` follow the patch's `ctl.transport` with no wire. The steps are counted from the start of the song, so a seek lands on the step that belongs there. When the song stops, so does the note, and the first step is next.
- A trigger on `step` plays the next step. With a wire into `step` the song is not followed, whatever `beats` says.
- Every step is a value input, so a step's key can be set, or wired to anything that outputs a number.
- `at` is the step that was played last, from 1, a rest too. It is 0 before the first and once the song has stopped.

In time with the song:

```
node clock ctl.transport bpm=120
node steps note.steps s1=57 s2=-1 s3=64 s4=60 length=4 beats=0.25
node voice audio.pluck
node out   audio.out
wire steps.notes -> voice.notes
wire voice.audio -> out.audio
```

By a beat of its own:

```
node beat  ctl.pulse rate=4
node steps note.steps s1=57 s2=60 s3=64 s4=-1 length=4
node voice audio.pluck
wire beat.tick   -> steps.step
wire steps.notes -> voice.notes
```

A loop of the song whose length is no whole number of times the pattern may begin the step after its end for less than a block before it goes back.
