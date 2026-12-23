# audio.pluck

A plucked tone played by notes. Each note-on starts the tone at the note's pitch and loudness, on the exact frame, and it fades by itself.

- One voice: a new note replaces the one that is sounding. Note-offs are ignored because the tone fades on its own.
- `decay` is the time to fade to silence.

```
node beat  ctl.pulse rate=2
node steps note.steps s1=45 s2=52
node voice audio.pluck decay=0.8
node out   audio.out
wire beat.tick   -> steps.step
wire steps.notes -> voice.notes
wire voice.audio -> out.audio
```
