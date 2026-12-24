# audio.multisample

Plays a recorded instrument: a piano with every third key recorded at six strengths, a drum kit with several takes of each hit. The instruments that ship (`instrument.piano` and the others) are this kind with a sound in it.

```
node keys   keys.in
node piano  audio.multisample sound=blob:3f9e463713fdf02bd271dbab85fd21e50cec915df2f105d5a2b5149e8c314c92:piano
node out    audio.out

wire keys.notes  -> piano.notes
wire piano.audio -> out.audio
```

- **`sound`** is the instrument, in the format below. Until its bytes are there the node is silent. A sound set in place of another stops the notes of the first.
- **`touch`** is how much the strength of a hit counts, in loudness and in which recording plays: 0 plays every hit alike, 1 as the instrument does, 2 exaggerates.
- **`tone`** makes it darker below 0 and brighter above, by up to 12 dB.
- **`attack`** fades notes in; at 0 a recording starts at its first sample, on the frame of the note. **`release`** makes notes die away faster or slower than the instrument lets them.
- **`pedal`**, **`bend`**, **`range`** and **`transpose`** are as in `audio.soundfont`.
- No key is silent: up to seven semitones outside the keys it was recorded for the last recording is stretched, further out the nearest octave plays. A kit, whose recordings are each for one key, plays only the keys it has.
- 64 notes sound at once. When it gets crowded the quietest fade out first, in 5 ms, so nothing clicks and no new note waits.
- The recordings are decoded while they play and take no memory beyond their bytes. A silent instrument costs next to nothing.

## The format

`core/sounds/make` builds these files from recordings. All numbers are little-endian.

| At | What |
|---|---|
| 0 | `OJSOUND1` |
| 8 | u32 where the zones start, u32 how many; u32 where the samples start, u32 how many |
| 24 | eight bytes that tell this sound from any other |
| 32 | i16 loudness of the whole, in tenths of a dB; u16 0 |
| 36 | u32 where the credit is, u32 its length: UTF-8 text, its name on the first line and then the source and its licence, for people |
| 44 | 0 up to 48, the start of the rest |

A **zone** (24 bytes) says when a sample plays:

| At | What |
|---|---|
| 0 | u8 lowest and highest key, u8 lowest and highest velocity (1 to 127) |
| 4 | u8 whose turn it is, u8 of how many: hits of a key take turns |
| 6 | u8 its group, u8 the group it cuts off (0 for none), as a closed hi-hat does an open one |
| 8 | u16 sample, i16 the key it was recorded at, in cents |
| 12 | i16 loudness at the lowest and at the highest velocity, in tenths of a dB; between them it goes with the logarithm of the velocity plus 6 |
| 16 | u16 milliseconds it takes to fall by 60 dB once let go; i16, for a zone that plays when a key goes up, hundredths of a dB it is quieter for each second the note had sounded |
| 20 | u8 1 when it plays as a key goes up; u8 how far it follows the keys, in percent; i8 side, -100 to 100; u8 1 when it plays to its end whatever the key does |

A **sample** (24 bytes) says where a recording lies:

| At | What |
|---|---|
| 0 | u32 where its slices start, u32 frames |
| 8 | u32 slices from its start to where its loop starts and ends (0 and 0: none) |
| 16 | u32 frames a second |
| 20 | u8 channels, 1 or 2; u8 how much of each sample was taken off the next before it was stored, in percent; u16 hundredths of a dB a loop loses in a second |

A **slice** is eight bytes and holds 20 samples of one channel; with two channels their slices alternate. The upper 4 bits are a step size, then come 20 differences of 3 bits from what the four samples before foretell, exactly as in the [Quite OK Audio format](https://qoaformat.org/qoa-specification.pdf). Each sample is then added to the given part of the one before, which keeps the noise of the coding low where the ear hears it best. There are no frames: the decoder starts at the start of a sample with the weights 0, 0, -8192 and 16384 and an empty history, and goes back to what it was at the start of a loop.
