# audio.send

Lets a part of a sound go somewhere else too: `amount` from 0, nothing, to 1, all of it. A change moves there in at most 10 ms, so a hand on it does not click.

- It is what stands on the cable from a track to an effect that several tracks share, such as one reverb for the whole band. The canvas shows only the cable; how much goes there is pulled on the head of the track while the lane of the shared effect is chosen.
- `amount` is an input like any other: a lane of automation, a knob or a slow wave can turn it, for an echo on one word.

```
node osc  audio.saw
node some audio.send amount=0.25
node hall audio.reverb mix=1
node both audio.mix
node out  audio.out
wire osc.audio -> some.audio
wire some.audio -> hall.audio
wire osc.audio -> both.a
wire hall.audio -> both.b
wire both.audio -> out.audio
```
