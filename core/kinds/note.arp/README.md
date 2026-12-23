# note.arp

Plays the keys of a held chord one after the other, in time with the song.

- `beats` is the length of a step: 0.25 is a sixteenth note, 0.5 an eighth, 1 a quarter.
- `order` is 0 for up, 1 for down, 2 for up and down, 3 for the order the keys were pressed in.
- `octaves` repeats the chord that many octaves up before it begins again, and `gate` is how much of a step each note sounds.
- With `hold` at 1 the chord goes on when the hand is lifted, until the next chord is pressed.
- `position` and `bpm` follow the patch's `ctl.transport` with no wire. While the song plays the steps are on its beats, and a chord pressed up to a quarter of a step late still sounds at once. While it stands still, or with no transport, the first key begins at once at the tempo.

```
node clock ctl.transport bpm=120 autoplay=0
node keys  keys.in
node arp   note.arp octaves=2
node synth audio.poly
node out   audio.out
wire keys.notes  -> arp.notes
wire arp.notes   -> synth.notes
wire synth.audio -> out.audio
```
