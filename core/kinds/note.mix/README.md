# note.mix

Plays the notes of two sources on one instrument. An input has one wire, so this is how two keyboards, or a keyboard and a step sequence, reach one input.

- A key held on both ends when the last of them lets go.
- Chain them for more than two sources.

```
node keys  keys.in
node steps note.steps
node both  note.mix
node bass  audio.voice family=7
node out   audio.out
wire keys.notes  -> both.a
wire steps.notes -> both.b
wire both.notes  -> bass.notes
wire bass.audio  -> out.audio
```
