# audio.gain

Multiplies a stream by `gain`. 1 leaves it unchanged, 0 silences it.

- By default the gain changes in one step at a block boundary. Wire a smoothed value into `gain` to fade without clicks, or set `glide` to the seconds a change from silence to 1 takes: the gain then moves there at that pace, frame by frame. A track's strip on its own sound sets `glide=0.01`, the pace of `audio.out`'s fader.

```
node osc  audio.saw
node quiet audio.gain gain=0.25
node out  audio.out
wire osc.audio -> quiet.audio
wire quiet.audio -> out.audio
```
