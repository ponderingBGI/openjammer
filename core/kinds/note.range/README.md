# note.range

Lets through the notes from `low` to `high`, both included, and moves them by `transpose`. Two of them split a keyboard: the low keys play one sound, the high keys another.

- Keys are MIDI numbers: 60 is C4, the middle C.
- `low` and `high` are the keys that are pressed, before `transpose`.
- A key held while a value changes ends the note it began.

```
node keys  keys.in
node left  note.range high=59
node right note.range low=60
node bass  audio.voice family=7
node bell  audio.voice family=5
node both  audio.mix
node out   audio.out
wire keys.notes  -> left.notes
wire keys.notes  -> right.notes
wire left.notes  -> bass.notes
wire right.notes -> bell.notes
wire bass.audio  -> both.a
wire bell.audio  -> both.b
wire both.audio  -> out.audio
```
