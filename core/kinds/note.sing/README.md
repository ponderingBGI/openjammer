# note.sing

Turns one voice into notes: hum, sing or whistle a melody, or play it on one string, and an instrument plays it.

- It follows one note at a time, from about 70 Hz to 2,400 Hz, and gives the nearest key. A wavering voice stays on its key, a slide gives the key it comes to rest on, and the same note sung twice is two notes.
- `level` is how loud a sound has to be to count. Raise it in a noisy room.
- `transpose` moves the notes, 12 for an octave up.
- How loud it is sung is how hard the note is played.
- A note comes about 50 ms after it is sung: that long it takes to be sure of a pitch.
- With loudspeakers the microphone hears the instrument too: use headphones.

```
node mic   audio.in
node sing  note.sing transpose=12
node synth audio.poly
node out   audio.out
wire mic.audio   -> sing.audio
wire sing.notes  -> synth.notes
wire synth.audio -> out.audio
```
