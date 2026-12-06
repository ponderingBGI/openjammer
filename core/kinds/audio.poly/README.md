# audio.poly

A tone for playing: up to eight notes at once, each held while its key is down and let go when it comes up. It is the kind to wire behind `keys.in` or `midi.in`.

- A note-on starts a voice at the note's pitch, louder and brighter the harder it is played. It rises to full in `attack` seconds, stays while the key is down, and after the note-off falls to silence in about `release` seconds. A voice is one key on one channel. A voice that has fallen silent is free; when all eight sound, a new note takes the one that started first, and rises from silence.
- `bend` from -1 to 1 bends every voice by up to `range` semitones, as a pitch bend wheel does.
- `sustain` at 0.5 or more holds the voices whose keys come up, as a sustain pedal does, until it drops again.
- With no voice sounding, the output is exactly silent.

```
node keys  keys.in
node synth audio.poly release=0.4
node out   audio.out
wire keys.notes   -> synth.notes
wire keys.bend    -> synth.bend
wire keys.sustain -> synth.sustain
wire synth.audio  -> out.audio
```
