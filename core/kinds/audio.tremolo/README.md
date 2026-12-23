# audio.tremolo

Makes a sound louder and softer, over and over, or sends it from side to side.

- `rate` is how often, `depth` how far: at 1 it goes down to silence.
- `shape` goes from a smooth swell at 0 to a chop at 1, on and off like a gate. Its edges are a few milliseconds long, so they do not click.
- `spread` moves the two sides apart. At 0 they swell together, at 1 one is loud when the other is soft, which is an auto-pan.
- It swells as far above the sound as it goes below it, so the whole stays as loud as it was. At the full depth the loudest moment is up to 4 dB over the sound that came in.
- It takes mono or stereo and gives stereo.
- For a tremolo in time with the song, wire a `ctl.cycle` into the `gain` of an `audio.gain`.

```
node keys  keys.in
node piano audio.voice family=2
node trem  audio.tremolo rate=5 depth=0.6 spread=1
node out   audio.out
wire keys.notes  -> piano.notes
wire piano.audio -> trem.audio
wire trem.audio  -> out.audio
```
