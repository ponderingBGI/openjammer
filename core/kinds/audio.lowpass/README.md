# audio.lowpass

A gentle low-pass filter (6 dB per octave): lowers everything above `cutoff`.

- `cutoff` is read once per block, so a fast sweep moves in small steps.
- It has no resonance. It suits smoothing and darkening, not acid lines.

```
node osc audio.saw freq=110
node lp  audio.lowpass cutoff=600
node out audio.out
wire osc.audio -> lp.audio
wire lp.audio  -> out.audio
```
