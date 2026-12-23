# audio.chorus

Makes one sound into several: a copy that comes a moment later and drifts in pitch is played with it, another one on each side.

- `rate` is how often a copy drifts away and back, `depth` how far: 0 leaves it where it is, 1 lets it come all the way up to the sound.
- `mix` is how much of the copy you hear. 0.5 is the fullest, and 1 is the copy alone, which is a vibrato.
- `delay` is how far behind the copy is on the average. With a short one and some `feedback` it is a flanger, which is what `audio.flanger` is made of.
- It takes mono or stereo and gives stereo: the right side is a quarter of a turn ahead of the left.
- It is as loud as what came in, at every `mix` and `feedback`. A sound of few notes, such as a bass, gets a little louder and softer as the copy drifts, as with any chorus.

```
node keys  keys.in
node synth audio.poly
node wide  audio.chorus rate=0.6 depth=0.25
node out   audio.out
wire keys.notes  -> synth.notes
wire synth.audio -> wide.audio
wire wide.audio  -> out.audio
```
