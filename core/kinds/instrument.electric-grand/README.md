# instrument.electric-grand

An electric grand, a Yamaha CP80, recorded.

```
node keys keys.in
node it   instrument.electric-grand
node out  audio.out

wire keys.notes -> it.notes
wire it.audio   -> out.audio
```

- It plays A0 to C8.
- `touch` is how much the strength of a key counts, `tone` makes it darker or brighter, `attack` fades notes in, `release` makes them die away faster or slower, and `room` is how much of the room is heard.
- It is a kind made of a patch: [`audio.multisample`](../audio.multisample/README.md) with this sound, into [`audio.reverb`](../audio.reverb/README.md).
- The recordings: Yamaha CP80 by Greg Sullivan, CC BY 3.0, https://creativecommons.org/licenses/by/3.0/ Changed: cut, looped, evened out.
