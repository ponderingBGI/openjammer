# audio.tuner

Says which note a sound is and how far off, to tune an instrument by.

- `key` is the nearest key: 69 is the A above middle C, 0 is nothing heard. `cents` is how far the sound is from it: -50 is half way to the key below, 50 half way to the one above, 0 is in tune.
- It hears one string at a time, from 28 Hz, under the low B of a bass, to 1,500 Hz.
- `a4` is what the A above middle C is tuned to.
- It only listens: the sound it is wired to goes on as it was.

```
node in    audio.in
node tuner audio.tuner
wire in.audio -> tuner.audio
```
