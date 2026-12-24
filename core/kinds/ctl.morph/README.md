# ctl.morph

One fader that turns up to sixteen inputs at once, from one mood of the patch to another: the verse on the left, the drop on the right. Each output `v1` to `v16` goes from what `a1` to `a16` hold with the fader at 0 to what `b1` to `b16` hold with it at 1.

- Wire an output into each input it turns, and write what that input holds at either end in the input's own unit. The two may be either way round, or the same.
- `glide` is how many seconds the fader takes for all of its way when `at` changes, and a part of the way takes that much less: with 0 it is there at once, with 8 one jump of `at` is a slow build-up. `now` is where it is on that way.
- `log` says which outputs go by equal ratios, as a frequency is heard, and not in a straight line: a number made of 1 for `v1`, 2 for `v2`, 4 for `v3` and so on, added up. An output whose ends are not both above 0 goes straight all the same.
- When the patch starts the fader stands at `at`.
- To play it by hand, wire a fader of a MIDI device into `at`. An automation lane of the song moves it with `target="<node>.at"`.

```
node saw   audio.saw freq=110
node lp    audio.filter
node verb  audio.reverb
node out   audio.out
node mood  ctl.morph at=0.5 a1=300 b1=6000 log=1 a2=0.1 b2=0.6
wire saw.audio -> lp.audio
wire lp.audio -> verb.audio
wire verb.audio -> out.audio
wire mood.v1 -> lp.cutoff
wire mood.v2 -> verb.mix
```
