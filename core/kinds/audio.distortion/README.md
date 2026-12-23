# audio.distortion

A soft clip: rounds off the peaks of a sound so that it grows warm, then fuzzy. `drive` sets how hard, `level` how loud the result is.

- At `drive` 0 the sound passes clean. Higher, quiet parts are raised more than loud ones, up to about 30 dB at 1.
- A sample at full level (1) stays at full level whatever the drive, and nothing comes out louder than `level`. A louder input is held at full level first.
- The curve is the one the old app's distortion used, without its loss of level: there `amount` 0.5 came out about 9 dB quieter.
- It takes mono or stereo and gives what it got.

```
node osc  audio.saw freq=110 level=0.4
node fuzz audio.distortion drive=0.7 level=0.5
node out  audio.out
wire osc.audio  -> fuzz.audio
wire fuzz.audio -> out.audio
```
