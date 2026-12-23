# audio.subtract

Takes one sound from another sample by sample: `audio` is `a` minus `b`. An unwired `b` is silence, so `a` passes through. Two copies of the same sound cancel to silence, which is how to hear what an effect adds: subtract the dry sound from the wet one.

This is the old app's Subtract node (`builtin.subtract`) on audio. `audio.mix` adds.

```
node osc  audio.saw freq=110 level=0.4
node lp   audio.lowpass cutoff=400
node diff audio.subtract
node out  audio.out
wire osc.audio  -> lp.audio
wire osc.audio  -> diff.a
wire lp.audio   -> diff.b
wire diff.audio -> out.audio
```
