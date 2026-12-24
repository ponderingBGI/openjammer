# audio.sample

Plays a sound kept as stored bytes: a WAV file named in the patch by its hash. Each trigger on `play` starts it on the trigger's own frame and plays it once: the whole sample, or the part between `start` and `end` when it is cropped.

- `sample` takes a WAV file of 16-bit whole numbers or of 32-bit floats, mono or stereo, at any sample rate. Put one in with `oj blob add song.oj kick.wav kick.sample`. Anything else, or no bytes yet, is silence.
- `speed` plays it faster or slower, and higher or lower with it. 1 plays it at its own rate, whatever the patch's rate is.
- `start` and `end` crop it: the part that plays, as parts of its length (0 is its start, 1 its end). A trigger starts the part at `start` and it stops at `end`; an end at or before the start plays nothing. A trigger that comes before the bytes plays the part from `start` when they come, and an end moved before where it plays stops it at once. The defaults play the whole sample.
- `loop` 0 plays it once. From 1 on it goes round until its `end` is moved to its start, and is put right by its triggers: one of four bars, wired to a transport's `bar` with `loop=4`, starts anew on every fourth bar, to the frame, and on the first one after a stop or a jump. Wire the transport's `playing` into `end` and it stops with the song.
- `level` scales it. The number a trigger carries is not used.
- The output is stereo when what reads it takes stereo. A mono file is heard on both sides, and a stereo file is mixed to one channel for a mono reader.
- One voice: a trigger while it plays starts it again.
- The kind reads the file where it lies in its memory and copies nothing. A sample counts against the kind's memory limit once, however many nodes play it: 256 MiB holds about 20 minutes of 16-bit stereo at 48 kHz. A larger set of samples needs `limit memory` in this kind.oj.

```
node beat ctl.pulse rate=2
node kick audio.sample sample=blob:e64574dc2c2eb8c2c4ef6d42daae2751d37c9d46055a51ebb98cdf836b316d0c:kick.wav
node out  audio.out
wire beat.tick  -> kick.play
wire kick.audio -> out.audio
```
