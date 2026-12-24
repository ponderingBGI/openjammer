# instrument.drum-machine

Two analogue drum machines, a deep one and a punchy one, on the keys of General MIDI.

```
node keys keys.in
node it   instrument.drum-machine kit=1
node out  audio.out

wire keys.notes -> it.notes
wire it.audio   -> out.audio
```

- `kit` 0 is the deep one, with a long bass drum and metal hats, 1 the punchy one, with a hard click and more noise.
- Its keys: 36 the bass drum, 38 the snare, 39 the clap, 42 the closed hat, 46 the open one, and the rest as in [`audio.drummachine`](../audio.drummachine/README.md). A closed hat stops an open one. Hits ring to their end.
- `tune` moves the drums up or down, `decay` makes them ring longer or shorter, `snap` gives more click and noise, `touch` is how much the strength of a hit counts, `drive` makes it denser, and `room` is how much of the room is heard.
- It is a kind made of a patch: [`audio.drummachine`](../audio.drummachine/README.md) into [`audio.reverb`](../audio.reverb/README.md). It is worked out as it plays, not recorded.
