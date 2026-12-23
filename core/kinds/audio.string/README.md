# audio.string

A plucked string: the Karplus-Strong algorithm, with sixteen voices. Wire `keys.in`, `midi.in` or `note.steps` into `notes`.

- Each note fills a delay line one period of its pitch long with a burst of noise. The noise is low-passed, scaled so its peak is 0.9, and seeded by the period, so a key always sounds the same. The line is then read round and round, and each sample read is replaced by the average of it and the next one, times `damping`. The averaging dulls the tone as it rings, and `damping` sets how long it rings: at 0.999 a low note sings for seconds, at 0.99 it is a short pluck.
- The line is a whole number of samples long, and the averaging takes half a sample off it, so high notes are slightly off: A4 is a line of 109 samples at 48 kHz, which sounds at about 442.4 Hz (48,000 / 108.5).
- `attack` and `release` are a gate that takes the clicks off a note: a straight rise in `attack` seconds, and after the key is let go a fall by a factor of e every `release` seconds. The string's own ringing is the decay.
- A voice's loudness is its velocity. `transpose` moves every note by that many semitones. `pedal` at 0.5 or more holds the voices whose keys come up.
- Sixteen voices. A new note takes a free voice, or else the one that started first, and plucks it again. A note-off lets go the newest voice of its key.
- `level` scales the sum. The output is mono.

Each node keeps sixteen lines of 16,384 samples (1 MiB), enough for the lowest keys at 96 kHz.

This is the old app's Karplus String (`builtin.karplus` in `crates/ojinstrument`), which also played the old app's pluck and bass voices: with the defaults it plays the same samples.

```
node beat  ctl.pulse rate=4
node steps note.steps s1=40 s2=47 s3=52 s4=59 length=4
node str   audio.string
node out   audio.out
wire beat.tick   -> steps.step
wire steps.notes -> str.notes
wire str.audio   -> out.audio
```
