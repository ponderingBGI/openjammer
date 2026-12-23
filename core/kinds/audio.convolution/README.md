# audio.convolution

Plays a sound through an impulse response: the sound of a room, a hall, a speaker cabinet or a spring, recorded as a WAV and kept as stored bytes. Each sample that comes in starts a copy of the impulse, as loud as the sample, and the copies add up.

- `impulse` takes a WAV of 16-bit whole numbers or 32-bit floats, mono or stereo. Put one in with `oj blob add song.oj hall.wav room.impulse`. One at another sample rate is read at the patch's rate, between its samples (not filtered, so keep it at the patch's rate for the cleanest sound). Without one, or with anything that is not such a WAV, nothing wet comes out.
- `mix` is how much of the convolved sound you hear: 1 is it alone, 0 the sound coming in alone. `level` scales the convolved sound only. The impulse is used as it is, not made louder or softer, so a long one can be much louder than what comes in: turn `level` down.
- It takes mono or stereo, and gives what it is given. A stereo sound goes through each side of a stereo impulse; a mono sound through both sides, mixed. A mono impulse is used for each side.
- It comes out 256 frames late (5.3 ms at 48 kHz), and says so with a `latency 256` line, so the engine delays the paths beside it to match and a render lines them up. The sound coming in is delayed as much inside it, so `mix` blends two sounds in step.
- It works in partitions of 256 frames: each block of sound in and each piece of the impulse is turned into a spectrum once, and every block of sound out is the sum of the products of the last blocks with the pieces (uniformly partitioned convolution, by overlap-save). Its output matches a direct convolution to within 1e-5 of a full-scale sample; held to one worked out in f64, a 2 s impulse was off by at most 7e-6 at a peak of 14.
- A new impulse is made ready 32 pieces at a time, about 0.17 s of it in each run, so a long one never holds up a block. A run covers at most 128 frames, so from the start of a patch each piece is ready long before the sound reaches it, and the first blocks are exact too. An impulse changed while sound rings has its tail grow back in over a few runs.
- Every piece but the first needs only sound that has already come in, so they are added while the next block fills. The work is the same in every run, however long the impulse; a sound that is silent for the length of the impulse costs next to nothing.
- Its memory is made once, with the node: 16 MiB, room for an impulse of 524,288 frames, 10.9 s at 48 kHz. A longer one is cut there. A kind of 256 MiB holds fifteen.
- The work grows with the impulse's length. In a release build on a 4-core cloud machine, a 2 s mono impulse at 48 kHz took 1.3 to 2.7% of one core (40 s of sound in 0.54 to 1.06 s), and stereo through a 3 s stereo impulse about 5%. With 10.8 s in stereo, 99 of 100 blocks of 64 frames (1.33 ms of sound) were done within 0.35 to 0.51 ms; before the work was spread, it was 1.7 to 2.1 ms.

```
node beat  ctl.pulse         rate=2
node steps note.steps        s1=57 s2=60 s3=64
node voice audio.pluck       decay=0.15
node room  audio.convolution mix=0.5 impulse=blob:91256044070f04e870cbd30ea9d3603006fe1811729fca87355028a0e25da1ae:room.wav
node out   audio.out
wire beat.tick   -> steps.step
wire steps.notes -> voice.notes
wire voice.audio -> room.audio
wire room.audio  -> out.audio
```
