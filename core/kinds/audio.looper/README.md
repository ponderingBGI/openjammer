# audio.looper

Records a phrase, plays it round and round, and lays more takes over it. Every take keeps time with the first one, so the layers stay locked together.

- `press` is the one pedal: each trigger does what a player means next. Empty, it records. While the loop plays, it records over it. Stopped or held by a pause, it plays. Pressed again before the beat it waits for, it takes the wait back. Pressed twice within half a second (in a short loop, half of its length) while the loop plays, it stops the loop: a layer the first of the two began is let go, and a take it ended is kept. So one foot switch does it all.
- What `press` began goes on round after round, each round a layer of its own, until the next `press`, which keeps what was played so far and plays on. A first take with a `length` rolls on into the next round in the same way; one without a `length` is ended by `press`, which sets how long the loop is. A press up to 0.3 s after a round has ended is meant for that round, so the few moments of the new one are let go.
- A round in which nothing was played (nothing above 0.003) is not kept, so there is time to think. With a `length`, a silent first take begins again.
- Where the loop jumps (round its end, at the edge of a layer, on a stop, an undo or a clear) it fades over 4 ms, so a held note does not click there.
- A trigger on `record` starts the first take. A second `record` ends it: the loop is as long as what was played, and a new layer starts recording at once. `stop` ends the first take and only plays it. A first take ended before it recorded a frame is let go, and the looper is empty again.
- A layer is recorded from where the loop is, for one time round, and then plays with the others. `record` while a layer records keeps what it has and starts the next one; `stop` keeps what it has and plays on.
- `stop` while the loop plays stops it; `play` starts it again from its beginning, and `record` while it is stopped records a layer from the beginning.
- `undo` takes away the last layer, or the one being recorded. Taking away the last one empties the looper, as `clear` does.
- `drop` takes away the layer whose number (from 1) its trigger carries, and the others keep their numbers and play on. `back` with the same number brings it back, as long as nothing was recorded in its place; after a `clear` too, one `back` for each layer. A new layer goes into a place nobody has used yet, and takes that of the layer taken away longest ago only when there is none.
- `pause` holds the loop: it fades out over 5 ms, and then nothing is heard or recorded of it, and the sound coming in still passes. With no beat to keep, it stands where it is, and `play` goes on from there. With a beat (see below), it goes on round silent while held, and a take or a layer being recorded takes silence where it was held, so the loop stays a whole number of beats long and on the beat; `play` brings it back where the beat has got to. Either way a first take or a layer recording goes on with it, fading in over 5 ms. `record`, `stop` and `undo` while it is held act as they would had it gone on; `clear` empties it.
- `mute1` to `mute8` at 1 silence layers 1 to 8, in the order they were recorded; the others play on as they were. A mute fades over 5 ms, so it does not click, and it does not touch what is being recorded. A mute belongs to its number, not to a take: after `undo` or `clear`, the next layer of that number is muted too.
- `layer1` to `layer8` hold the sound of a layer as a WAV file (16-bit or 32-bit float). Bytes that come there become that layer, a few frames a block, so nothing waits for a long one; bytes that go take their layer away. In an empty looper the file is the loop, and it stands stopped until `play` or `press`, or for the transport (`waits`). Over a loop it is as long as the loop: a shorter one goes round when it fits a whole number of times (within 2 %) and else plays once, and a longer one is cut. A file of another sample rate is brought to the patch's.
- `take <looper> <n>` on the engine keeps layer `n` as such a file ([service.md](../../docs/service.md)). Named on `layer<n>`, it changes nothing while the loop plays, and the loop is there again when the patch is opened. The app does this by itself for every layer.
- `waits` at 1 has a loop that comes from files wait for the transport, as one that played when the transport stopped: it begins with the next play, and `state` is 6 until then. At 0 it stands stopped. The app sets it to what the loop did last, so a loop that played with the song does so again when the project is opened, and one that was stopped stays stopped.
- `resume` plays the loop from so many seconds after its beginning, going round as often as that takes, and waits up to 10 seconds for a layer that is still being read. The output `resume` says where the loop is in the same way, and -1 while it does not play. With the two, the engine plays the loops on after a crash, in time with the song ([kinds.md](../../docs/kinds.md)).
- `length` above 0 ends the first take by itself after that many seconds, and the loop plays.
- Wire a beat to `beat` (`ctl.pulse` gives one) and the loop keeps the patch's time: a first take starts on the beat after `record`, and ends on the beat after `stop`, a second `record`, or `length`. So the loop is always a whole number of beats long. A first take begun before any beat came, as just before the song plays, starts at once and ends a whole number of beats after it began. While beats come, the loop stays where it was on them: a beat is seldom a whole number of frames, so every few rounds the loop comes round a frame or two sooner or later, faded over 4 ms like every jump. A loop that is not as long as some of the beats, as after a change of tempo, goes its own way. A patch with one `ctl.transport` needs no wire: with nothing wired into `beat`, the looper follows the transport's beats, which stop while it does not play. A `stop` while a first take waits for its beat ends it without a layer, even after a second `record` asked for one. Beats that stop for more than 4 seconds are no clock any more, and the looper waits for none.
- With nothing wired into `beat`, the loop also stops and starts with the patch's one `ctl.transport` (`playing`, `position` and `bpm` follow it by themselves). When the transport stands still, so does the loop: a take or a layer being recorded is kept up to there, a first take in a loop of whole beats, and a wait for the beat is taken back. When it plays on from the same place, the loop goes on from where it was. When it plays from anywhere else, the loop begins again on the next first beat of a bar, at the first bar line in the take, so it falls on the beat as it was recorded. Meanwhile `state` is 6, and a `press` or `play` lets the loop go on alone; one that was recorded to the beat comes back to it when the transport plays. Without a transport none of this happens.
- What you hear is the sound coming in times `dry` and every layer not muted times `wet`. A layer being recorded is not heard until it is done, so a sound played into it is never heard twice.
- It takes mono or stereo, and gives what it is given. Takes keep the channels the first take had.
- `state` is 0 empty, 1 waiting for a beat to record, 2 recording the first take, 3 playing, 4 recording a layer, 5 stopped, 6 held by a pause or for the transport. `layers` counts them, and `kept` says which there are: 1 for the first, 2 for the second, 4 for the third and so on, added up. `position` is how far round the loop is (0 to 1), and `loop` is its length in seconds, or how long the first take is so far. `level` is how loud the sound coming in is, falling off in about 60 ms.
- Its memory is made once, with the node: 64 MiB, room for 2^24 samples. A first take may use at most half, which is 174 seconds of mono or 87 of stereo at 48 kHz, and it ends there. A loop has up to 8 layers, fewer when a long one leaves no room. The kind's 2048 MiB hold fifteen loopers filled to the end, with the files of their layers.
- A loop, its layers and where it is are the node's state, so they stay through an edit of the patch. What outlives the engine is the files on `layer1` to `layer8`.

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
