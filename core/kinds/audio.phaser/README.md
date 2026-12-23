# audio.phaser

The slow swirl of an electric piano or a funk guitar: three tones are taken out of the sound, and they wander up and down together.

- `rate` is how often they wander, `depth` how far: at 1 it is two and a half octaves each way around 800 Hz.
- `feedback` makes what is left between them ring.
- `mix` is how much of the turned sound you hear. 0.5 takes the tones out all the way.
- It takes mono or stereo and gives stereo: the right side is a quarter of a turn ahead of the left.
- Six first-order all-pass filters in a row, mixed with the sound.

```
node keys  keys.in
node piano audio.voice family=2
node swirl audio.phaser rate=0.4
node out   audio.out
wire keys.notes  -> piano.notes
wire piano.audio -> swirl.audio
wire swirl.audio -> out.audio
```
