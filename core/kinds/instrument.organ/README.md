# instrument.organ

An electric tonewheel organ with a rotary speaker, as in rock, jazz and gospel.

```
node keys keys.in
node it   instrument.organ
node out  audio.out

wire keys.notes -> it.notes
wire it.audio   -> out.audio
```

- Every key plays. How hard it is hit does not count, as on the real one.
- `rotor` is the speed of the speaker: 0 slow, 1 fast. It takes its time to get there. Put it on a pad or a pedal.
- `tone` moves the drawbars: -1 mellow, 1 all of them out. `drive` makes chords growl, `percussion` adds a knock to notes played apart (1 the second harmonic, 2 the third), `vibrato` is the scanner chorus, and `room` is how much of the room is heard.
- It is a kind made of a patch: [`audio.organ`](../audio.organ/README.md), which has all nine drawbars, into [`audio.reverb`](../audio.reverb/README.md). It is worked out as it plays, not recorded.
