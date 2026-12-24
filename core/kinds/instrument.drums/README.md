# instrument.drums

A drum kit and hand percussion, on the keys of General MIDI, recorded.

```
node keys keys.in
node it   instrument.drums
node out  audio.out

wire keys.notes -> it.notes
wire it.audio   -> out.audio
```

- Its keys: 36 a kick, 38 a snare, 42 a closed hi-hat, and the rest of General MIDI's drums. A closed hi-hat stops an open one. Hits ring to their end.
- `touch` is how much the strength of a key counts, `tone` makes it darker or brighter, `attack` fades notes in, `release` makes them die away faster or slower, and `room` is how much of the room is heard.
- It is a kind made of a patch: [`audio.multisample`](../audio.multisample/README.md) with this sound, into [`audio.reverb`](../audio.reverb/README.md).
- The recordings: Virtuosity Drums by Versilian Studios and Karoryfer Samples, CC0; claps from the Versilian Community Sample Library, CC0. Changed: microphones mixed, cut, evened out.
