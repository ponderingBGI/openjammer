# audio.sampler

Plays notes on recorded sounds: up to eight samples spread across the keyboard, each pitched from its root note, with loop points, an envelope and sixteen voices. Wire `keys.in`, `midi.in` or `note.steps` into `notes`.

- `zone1` to `zone8` each take a WAV kept as stored bytes (16-bit whole numbers or 32-bit floats, mono or stereo, any rate): `oj blob add song.oj piano-c4.wav smp.zone1`. An empty zone is skipped.
- `root1` to `root8` say which key each sample sounds at, so that key plays it at its own speed and every other key is pitched by `2^((key - root) / 12)`. At -1 the root is read from the file's `smpl` chunk (with its cents), and is 60 (middle C) when the file has none.
- A note plays the zone whose root is nearest to it; on a tie, the lower one. So a sample every few keys covers the keyboard, and one sample covers all of it.
- `loop` at 1 loops each sample while its voice sounds, release included: between the loop points of the file's `smpl` chunk, or, when it has none, from `loop_start` to `loop_end` as parts of the sample's length (0 is its start, 1 its end). At 0 a sample plays once, and a voice that reaches the end of its sample is released.
- Between two samples a sound is read on a curve through the four around the place, so a note away from its root keeps its highs and gets no tones of its own.
- `attack`, `decay`, `sustain` and `release` shape each voice: a straight rise to full in `attack` seconds, a straight fall to `sustain` in `decay` seconds, held there while the key is down, and after it is let go a curve that falls by a factor of e every `release` seconds until it is 80 dB down and the voice is free.
- A voice's loudness is its velocity. A softer note is also darker: each voice has a one-pole low-pass that is at 500 Hz for the softest note and opens by seven octaves at full velocity.
- `pedal` at 0.5 or more holds the voices whose keys come up, as a sustain pedal does (wire `keys.sustain` to it). `bend` from -1 to 1 bends every voice by up to `range` semitones. `transpose` moves every note by that many semitones before its zone is chosen.
- Sixteen voices. A new note takes a free voice, or else the one that started first. A note-off lets go the newest voice of its key.
- The output is stereo when what reads it takes stereo. A mono sample is heard in the middle; a stereo sample is mixed to one channel for a mono reader.
- `level` scales the sum.

The samples count against the kind's memory once however many nodes play them (256 MiB: about 20 minutes of 16-bit stereo at 48 kHz). A large set needs `limit memory` in this `kind.oj`.

This is the old app's Sampler node (`builtin.sampler` in `crates/ojinstrument`) with zones and loops added: one zone with `loop` at 0 plays the same notes as it did, with the same envelope, velocity filter and voice stealing.

```
node beat  ctl.pulse rate=4
node steps note.steps s1=48 s2=55 s3=60 s4=67 length=4
node smp   audio.sampler attack=0.01 release=0.3
node out   audio.out
wire beat.tick   -> steps.step
wire steps.notes -> smp.notes
wire smp.audio   -> out.audio
```
