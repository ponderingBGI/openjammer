# ctl.sway

Movement on a dial that is still turned by hand: a slow wave, an envelope or how loud the kick is moves the input it goes to around what that is set to.

- Wire what moves into `by`, a number from 0 to 1, and `move` into the input. The input keeps the value it is set to: `set` it, let a lane of the song move it, or turn it, and the movement goes along.
- Where a knob of a device or a fader turns the input, wire that into `at`: the movement goes around where it stands. A lane of the song goes on while such a knob rests.
- `depth` is how much of the input's whole way the movement takes, from its lowest to its highest: 0.3 is a third of the dial. Below 0 it goes the other way.
- `rest` is what `by` is when nothing should move: 0 for an envelope, which pushes from where the dial is, and 0.5 for a wave, which swings to both sides.
- An input that goes from its lowest to a hundred times that or more, such as a frequency, is moved by equal ratios, as it is heard.

```
node saw   audio.saw freq=110
node lp    audio.filter cutoff=600
node out   audio.out
node wave  ctl.lfo rate=0.3
node sway  ctl.sway rest=0.5 depth=0.4
wire saw.audio -> lp.audio
wire lp.audio -> out.audio
wire wave.value -> sway.by
wire sway.move -> lp.cutoff
```
