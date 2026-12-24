# audio.voice

The old app's built-in instrument voices: sixteen families of drawn notes played across the keyboard, with no sample file. Wire `keys.in`, `midi.in` or `note.steps` into `notes`.

- `family` picks the voice: 0 synth keys, 1 piano, 2 electric piano, 3 organ, 4 mallet, 5 bell, 6 pluck, 7 bass, 8 strings, 9 brass, 10 reed, 11 flute, 12 lead, 13 pad, 14 percussion, 15 world.
- For each family the kind draws one note, middle C at 24 kHz, from a recipe of partials with their decays, an attack, a release tail and, where the family has them, vibrato, tremolo, stretched partials and breath noise. The note is played scaled so its peak is 0.9.
- The first note is drawn whole in the node's first block, before anything sounds, so a note on the first frame is heard. In a served patch that one block takes the few milliseconds, as adding a node of a new kind does.
- When `family` changes, the new note is drawn beside the one that sounds, 16 frames of it for each frame a block plays (1,024 in a block of 64, under a tenth of its time), so no block takes the few milliseconds the whole note costs. That takes 28 to 75 ms at 48 kHz, whatever the block size. Until it is ready, notes that start play the old family; from then on they play the new one. Voices that sound keep the note they began with and end as usual, so a change cuts nothing short and nothing waits for silence. Keeping two notes costs memory, which a kind has plenty of; the other way, silencing the old voices and holding back new notes until the drawing is done, would cut notes and drop the start of fast playing.
- A voice still playing the family from two changes ago fades out in 5 ms when a third family is chosen, and the third is drawn over its note after that. Changing back to the family that sounds while another is drawn stops the drawing.
- The drawn note is played once per key, pitched by `2^((key - 60) / 12)`. It is not looped, so even a held organ ends when its drawn note does (1 to 2.4 s).
- `attack`, `decay`, `sustain` and `release` shape each voice as in `audio.sampler`; the defaults are the old sampler's.
- A voice's loudness is its velocity, and a softer note is darker: a one-pole low-pass at 500 Hz for the softest note opens by seven octaves at full velocity.
- `pedal` at 0.5 or more holds the voices whose keys come up. `bend` from -1 to 1 bends every voice by up to `range` semitones. `transpose` moves every note.
- Sixteen voices. A new note takes a free voice, or else the one that started first.
- `level` scales the sum. The output is mono.

The old app's instrument nodes sounded like this. Its projects are opened with the recorded instruments (`instrument.*`) today:

| old node | family | transpose |
|---|---|---|
| keys | 0 synth keys | 0 |
| strings | 8 strings | -12 |
| winds | 10 reed | 0 |

The other families were the old app's instrument choices for an `instrument` node. Its pluck and bass were also played by the Karplus-Strong string, which is `audio.string`.

Each node keeps two drawn notes (450 KiB).

```
node beat  ctl.pulse rate=4
node steps note.steps s1=48 s2=55 s3=60 s4=67 length=4
node v     audio.voice family=1
node out   audio.out
wire beat.tick   -> steps.step
wire steps.notes -> v.notes
wire v.audio     -> out.audio
```
