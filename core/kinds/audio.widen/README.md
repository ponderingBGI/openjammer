# audio.widen

Turns a mono stream into a stereo one with the same sound on both sides.

- It is a converter (`converts audio 1 -> 2` in `kind.oj`): when a mono output is wired to an input that takes only stereo, the compiler puts this kind on the wire by itself. `oj check --formats` shows where. You can also use it as a node of your own.
- Both sides carry the sound at full level. Use `audio.pan` to place it.

```
node osc  audio.sine
node wide audio.widen
node out  audio.out
wire osc.audio -> wide.audio
wire wide.audio -> out.audio
```
