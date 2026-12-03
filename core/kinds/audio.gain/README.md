# audio.gain

Multiplies a stream by `gain`. 1 leaves it unchanged, 0 silences it.

- The gain changes in one step at a block boundary. Wire a smoothed value into `gain` to fade without clicks.

```
node osc  audio.saw
node quiet audio.gain gain=0.25
node out  audio.out
wire osc.audio -> quiet.audio
wire quiet.audio -> out.audio
```
