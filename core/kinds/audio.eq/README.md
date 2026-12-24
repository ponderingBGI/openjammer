# audio.eq

Three bands to make a sound darker, brighter, fuller or thinner.

- `low` lifts or lowers all that is under `low_freq`, `high` all that is above `high_freq`, and `mid` what is around `mid_freq`, each by up to 18 dB.
- `mid_q` is how narrow the middle band is: 0.8 is about two octaves wide, 12 takes out a single ringing tone and little beside it.
- With all three at 0 dB the sound is left exactly as it is.
- The dials glide, so a band can be swept while it plays. A band above 45% of the sample rate is held there.
- It adds no delay. To take a band out altogether use `audio.isolator`.
- It takes mono or stereo and gives what it got.

```
node keys  keys.in
node synth audio.poly
node eq    audio.eq low=4 mid=-3 mid_freq=500 high=5
node out   audio.out
wire keys.notes  -> synth.notes
wire synth.audio -> eq.audio
wire eq.audio    -> out.audio
```
