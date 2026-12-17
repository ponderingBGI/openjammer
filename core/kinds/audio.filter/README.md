# audio.filter

A resonant filter of the second order (12 dB per octave). `mode` chooses what it keeps: 0 low-pass, 1 high-pass, 2 band-pass, 3 notch.

- `cutoff` is the corner, or the centre for band-pass and notch. `resonance` is the Q: 0.707 is flat, higher rings at the cutoff, lower is softer.
- Band-pass peaks at 0 dB at the cutoff, so raising the resonance narrows it without making it louder. Low-pass and high-pass rise by about the resonance there: 20 is about +26 dB.
- `mode` takes the nearest whole number. The modes are numbered as in the old app's filter.
- It stays stable when the cutoff or the resonance moves, at any setting. A cutoff above 45% of the sample rate is held there.
- `cutoff` and `resonance` are read once per block, so a fast sweep moves in small steps.
- `audio.lowpass` is gentler (6 dB per octave), has no resonance and costs less. Use it to smooth or darken; use this one to shape a sound.
- It takes mono or stereo and gives what it got.

```
node osc  audio.saw freq=110 level=0.4
node bp   audio.filter mode=2 cutoff=800 resonance=4
node out  audio.out
wire osc.audio -> bp.audio
wire bp.audio  -> out.audio
```
