# note.chord

Plays a chord for each key that is pressed, always one of the song's key: every key fits, with one finger.

- `key` is the note the scale begins on: 0 is C, 1 is C sharp, up to 11 for B.
- `scale` is 0 for major, 1 for minor.
- `size` is 0 for a triad, 1 with the seventh, 2 with the ninth too.
- `strum` is the time between two notes of a chord, from the lowest up, as a hand goes over the strings: 0 is all at once, 0.03 a guitar. A key let go before the last one leaves the rest out.
- The key that is pressed is the lowest note. One that is not in the scale plays the chord of the next one below it.
- A note two held chords share ends with the last of them. A chord held while a value changes ends as it began.
- Before a `note.arp` it makes an arpeggio of one finger.

```
node keys  keys.in
node chord note.chord key=9 scale=1
node piano audio.voice family=1
node out   audio.out
wire keys.notes  -> chord.notes
wire chord.notes -> piano.notes
wire piano.audio -> out.audio
```
