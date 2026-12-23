# audio.looper

Records a phrase, plays it round and round, and lays more takes over it. Every take keeps time with the first one, so the layers stay locked together.

- `press` is the one pedal: each trigger does what a player means next. Empty, it records. While the first take records, it ends it and plays. While the loop plays, it records a layer; while a layer records, it keeps it and plays on. Stopped or held by a pause, it plays. Pressed again before the beat it waits for, it takes the wait back. A take that has just ended by itself (a layer after one time round, a first take at its `length`) is not followed by another when the press meant to end it comes up to 0.3 s late.
- Where the loop jumps (round its end, at the edge of a layer, on a stop, an undo or a clear) it fades over 4 ms, so a held note does not click there.
- A trigger on `record` starts the first take. A second `record` ends it: the loop is as long as what was played, and a new layer starts recording at once. `stop` ends the first take and only plays it. A first take ended before it recorded a frame is let go, and the looper is empty again.
- A layer is recorded from where the loop is, for one time round, and then plays with the others. `record` while a layer records keeps what it has and starts the next one; `stop` keeps what it has and plays on.
- `stop` while the loop plays stops it; `play` starts it again from its beginning, and `record` while it is stopped records a layer from the beginning.
- `undo` takes away the last layer, or the one being recorded. Taking away the last one empties the looper, as `clear` does.
- `pause` holds the loop: it fades out over 5 ms, and then nothing is heard or recorded of it, and the sound coming in still passes. With no beat to keep, it stands where it is, and `play` goes on from there. With a beat (see below), it goes on round silent while held, and a take or a layer being recorded takes silence where it was held, so the loop stays a whole number of beats long and on the beat; `play` brings it back where the beat has got to. Either way a first take or a layer recording goes on with it, fading in over 5 ms. `record`, `stop` and `undo` while it is held act as they would had it gone on; `clear` empties it.
- `mute1` to `mute8` at 1 silence layers 1 to 8, in the order they were recorded; the others play on as they were. A mute fades over 5 ms, so it does not click, and it does not touch what is being recorded. A mute belongs to its number, not to a take: after `undo` or `clear`, the next layer of that number is muted too.
- `length` above 0 ends the first take by itself after that many seconds, and the loop plays.
- Wire a beat to `beat` (`ctl.pulse` gives one) and the loop keeps the patch's time: a first take starts on the beat after `record`, and ends on the beat after `stop`, a second `record`, or `length`. So the loop is always a whole number of beats long. A patch with one `ctl.transport` needs no wire: with nothing wired into `beat`, the looper follows the transport's beats, which stop while it does not play. A `stop` while a first take waits for its beat ends it without a layer, even after a second `record` asked for one. Beats that stop for more than 4 seconds are no clock any more, and the looper waits for none.
- What you hear is the sound coming in times `dry` and every layer not muted times `wet`. A layer being recorded is not heard until it is done, so a sound played into it is never heard twice.
- It takes mono or stereo, and gives what it is given. Takes keep the channels the first take had.
- `state` is 0 empty, 1 waiting for a beat to record, 2 recording the first take, 3 playing, 4 recording a layer, 5 stopped, 6 held by a pause. `layers` counts them, `position` is how far round the loop is (0 to 1), and `loop` is its length in seconds, or how long the first take is so far.
- Its memory is made once, with the node: 32 MiB, room for 2^23 samples. A first take may use at most half, which is 87 seconds of mono or 43 of stereo at 48 kHz, and it ends there. A loop has up to 8 layers, fewer when a long one leaves no room. A kind of 256 MiB holds seven loopers.
- A loop, its layers and where it is are the node's state, so they stay through an edit of the patch.

```
node beat  ctl.pulse rate=2
node steps note.steps s1=60 s2=64 s3=67
node voice audio.pluck decay=0.3
node every ctl.pulse rate=0.25
node loop  audio.looper length=2
node out   audio.out
wire beat.tick    -> steps.step
wire steps.notes  -> voice.notes
wire voice.audio  -> loop.audio
wire every.tick   -> loop.record
wire beat.tick    -> loop.beat
wire loop.audio   -> out.audio
```

Here a layer is laid on every 4 seconds: the first take is the first two seconds, and each `record` after that records one more time round.
