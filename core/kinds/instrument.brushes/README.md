# instrument.brushes

A drum kit played with brushes, on the keys of General MIDI, recorded.

```
node keys keys.in
node it   instrument.brushes
node out  audio.out

wire keys.notes -> it.notes
wire it.audio   -> out.audio
```

- Its keys: 36 a kick, 38 a tap on the snare, 39 a slap, 37 and 40 a brush stirred across the skin, 42 a closed hi-hat, 44 its foot, 46 an open one, 41 to 50 the toms, 51 a ride, 49 a crash. A closed hi-hat stops an open one. Hits ring to their end.
- `touch` is how much the strength of a key counts, `tone` makes it darker or brighter, `attack` fades notes in, `release` makes them die away faster or slower, and `room` is how much of the room is heard.
- It is a kind made of a patch: [`audio.multisample`](../audio.multisample/README.md) with this sound, into [`audio.reverb`](../audio.reverb/README.md).
- The recordings: Swirly Drums by Karoryfer Samples (D. Smolken), CC0. Changed: microphones mixed, cut, evened out.
