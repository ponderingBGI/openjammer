# instrument.strings

The strings of an orchestra, bowed, recorded.

```
node keys keys.in
node it   instrument.strings
node out  audio.out

wire keys.notes -> it.notes
wire it.audio   -> out.audio
```

- It plays D1 to E7.
- `touch` is how much the strength of a key counts, `tone` makes it darker or brighter, `attack` fades notes in, `release` makes them die away faster or slower, and `room` is how much of the room is heard.
- It is a kind made of a patch: [`audio.multisample`](../audio.multisample/README.md) with this sound, into [`audio.reverb`](../audio.reverb/README.md).
- The recordings: VSCO 2 Community Edition by Versilian Studios, CC0. Changed: cut, looped, evened out.
