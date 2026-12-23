# note.trigger

Presses a button with each note that begins, on the note's own frame. Letting go of the key does nothing.

This is what stands on the cable when notes are put into a trigger's socket on the canvas; there it is no card. For one key alone, put a `note.range` before it:

```
node keys  keys.in
node low   note.range low=36 high=36
node press note.trigger
node loop  audio.looper
wire keys.notes  -> low.notes
wire low.notes   -> press.notes
wire press.press -> loop.record
```
