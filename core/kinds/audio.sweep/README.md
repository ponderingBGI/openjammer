# audio.sweep

A lowpass filter whose cutoff moves between `low` and `high`, `rate` times a second.

- It is a kind made of a patch: `patch.oj` holds a `ctl.lfo`, a `ctl.scale` and an `audio.lowpass`, and `kind.oj` says which of their ports are this kind's own. Copy the folder to make your own.
- In a patch that uses it as the node `wah`, the nodes inside are `wah/lfo`, `wah/span` and `wah/lp`. `oj check --clocks` and a failure report name them that way.

```
node osc  audio.saw freq=110 level=0.4
node wah  audio.sweep rate=2
node out  audio.out
wire osc.audio -> wah.audio
wire wah.audio -> out.audio
```
