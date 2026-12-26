# instrument.cello

One cello, bowed, recorded.

```
node keys keys.in
node it   instrument.cello
node out  audio.out

wire keys.notes -> it.notes
wire it.audio   -> out.audio
```

- It plays C2 to C6.
- It was recorded without vibrato. `wheel` is the vibrato of the hand: 0.3 unless you say otherwise, 0 for a straight tone, more on a note that should cry.
- `touch` is how much the strength of a key counts, `tone` makes it darker or brighter, `attack` fades notes in, `release` makes them die away faster or slower, and `room` is how much of the room is heard.
- It is a kind made of a patch: [`audio.multisample`](../audio.multisample/README.md) with this sound, into [`audio.reverb`](../audio.reverb/README.md).
- The recordings: Karoryfer x bigcat cello, played by Kamila Borowiak, CC0. Changed: cut, looped, evened out.
