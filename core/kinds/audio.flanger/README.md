# audio.flanger

The jet: a copy of the sound two thousandths of a second behind it glides nearer and further, and the two together ring at tones that sweep up and down.

- `rate` is how often it sweeps, `depth` how far, `feedback` how sharply it rings, and `mix` how much of the copy you hear: 0.5 sweeps the deepest.
- It is made of a patch: `patch.oj` holds one `audio.chorus` with a short `delay`. Go inside it to change that.
- It takes mono or stereo and gives stereo.

```
node osc   audio.saw freq=110 level=0.4
node jet   audio.flanger rate=0.2 feedback=0.7
node out   audio.out
wire osc.audio -> jet.audio
wire jet.audio -> out.audio
```
