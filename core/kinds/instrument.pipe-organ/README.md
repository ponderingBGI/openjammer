# instrument.pipe-organ

A pipe organ, its stops open, recorded.

```
node keys keys.in
node it   instrument.pipe-organ
node out  audio.out

wire keys.notes -> it.notes
wire it.audio   -> out.audio
```

- It plays C1 to E7.
- `touch` is how much the strength of a key counts, `tone` makes it darker or brighter, `attack` fades notes in, `release` makes them die away faster or slower, and `room` is how much of the room is heard.
- It is a kind made of a patch: [`audio.multisample`](../audio.multisample/README.md) with this sound, into [`audio.reverb`](../audio.reverb/README.md).
- The recordings: Versilian Community Sample Library, CC0. Changed: cut, looped, evened out.
