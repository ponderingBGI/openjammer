# audio.mono

Turns a stereo stream into a mono one: the mean of the two sides.

- It is a converter (`converts audio 2 -> 1` in `kind.oj`): when a stereo output is wired to an input that takes only mono, the compiler puts this kind on the wire by itself. `oj check --formats` shows where. You can also use it as a node of your own.
- A sound that is on one side only comes out at half its level. Two sides that are each other's opposite cancel.

```
node osc  audio.sine
node side audio.pan pan=1
node one  audio.mono
node out  audio.out
wire osc.audio -> side.audio
wire side.audio -> one.audio
wire one.audio -> out.audio
```
