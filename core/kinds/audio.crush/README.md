# audio.crush

A bitcrusher: makes a sound rough and small, as an old sampler, a game console or a broken radio does.

- `rate` is how many times a second the sound is looked at; in between it stands still. The lower, the more tones come in that were not in the sound. At 48000 it is all there.
- `bits` is how fine the steps are it may stand on. At 16 none is heard, at 8 there is a hiss under quiet sounds, at 3 they are torn, and at 1 only what is loud is left. What is quieter than half a step is silent.
- `mix` is how much of it you hear: at 0.3 a drum kit gets an edge and keeps its body.
- What it adds is bright. An `audio.lowpass` behind it makes it sound old rather than sharp.
- It takes mono or stereo and gives what it got, with no delay.

```
node keys  keys.in
node synth audio.poly
node crush audio.crush rate=6000 bits=6
node out   audio.out
wire keys.notes  -> synth.notes
wire synth.audio -> crush.audio
wire crush.audio -> out.audio
```
