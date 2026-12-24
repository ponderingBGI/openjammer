# audio.recorder

Records a stream into stored bytes: a WAV file of 32-bit floats at the patch's rate, mono or stereo as the stream is, named by its hash like any `blob:` constant, so that `audio.sample` plays it. The host provides this kind; it has no `kind.rs`.

- **Start and stop.** A trigger on `start` begins a take on its own frame, and one on `stop` ends it on its frame; a stop and a start on the same frame end one take and begin the next. `gate` does the same as a level: a take begins on the first frame of the block in which it rises to 0.5 or more and ends on the block in which it falls below. A `start` or a rising gate while a take is recording changes nothing, nor does a `stop` while none is.
- **As long as you play.** With `seconds` at 0, as it is when not set, it records until it is stopped. A blob holds 256 MiB (ten minutes of stereo up to 55 kHz, 349 s of stereo at 96 kHz): there the take ends and the next one begins on the next frame, so a long set is several takes that join without a gap. With `seconds` set, up to 600, a take ends by itself there, or at what a blob holds. A take for a pass of the timeline is always one, and ends at the bound. Nothing is made while it records. In a served patch its memory is made before it begins, off the engine's thread, with room for the longest take, and the next take's as soon as one begins; a take begun before that memory is ready (two begun a moment apart) starts on the first block that has it.
- **The take.** When a take ends, its WAV file is made off the audio clock and handed on on `take` at the node's next run: the bytes and nothing else, as a wire hands on any blob, so `wire rec.take -> player.sample` plays the newest take. Takes are handed on in the order they were recorded, a short one after a long one before it. `recording` is 1 while a take records, and `length` its length so far in seconds, or that of the last take.
- **Kept beside the patch.** A served patch keeps every take in `song.oj.blobs/`, under its hash, as soon as it is made, and tells every client `recorded <node> blob:<hash>:<name>.wav <seconds>`, where the name is the recorder's own, without the nodes it lies inside: set an input to that constant to keep the take in the patch (`set player.sample blob:...`). `oj blob gc` removes a take that nothing names. A take that ended as the service stops is waited for up to 5 seconds while its file is made. One still recording then, or as the engine is killed, is kept too: what it holds is added ten times a second to a file beside the patch (`song.oj.recording.<began>.<rate>.<channels>.<node>.f32`), which goes once the take is kept. What is left of one is made a take when the patch is opened again, and said as `recorded` to every client that comes. It lacks at most the last moment.
- **In a render** a take is made at once, on the frame it ends, so a render gives the same bytes each time, and one still recording at the end of the render is ended there. When a path of the patch is late (a plugin, `audio.convolution`), the recorder hears its stream that late, as every node that ends a path does, and a render leaves those first frames out of a take as it leaves them out of its sound. Its triggers come as late, and the recorder moves its gate's edges as late itself, so a take lines up with the patch's own time. `oj render <patch> --takes DIR` writes each as `DIR/<node>-<n>.wav`, with a dot for each slash in the node's id, and refuses an `--out` that one of them would write over; without it the render says each take's length and hash.
- **For the timeline.** Wired from a `timeline.track`'s `start` and `stop`, it records each pass the track records, from the frame it begins to the frame it ends, and the take goes into the song as the pass's sound (see "The timeline" in `core/README.md`). Its bounds hold there too: the take ends at the pass's stop, at `seconds`, or at what a blob holds, whichever comes first, so a recorder with `seconds=30` on a 45-second pass gives that pass 30 seconds of sound. While a pass records, the served patch keeps what it holds so far beside the take's journal, so that an engine killed while it records loses at most the last moment of it.
- A page records nothing: the node is silent there.

```
node mic    audio.in
node rec    audio.recorder seconds=30
node player audio.sample
node out    audio.out
wire mic.audio    -> rec.audio
wire rec.take     -> player.sample
wire player.audio -> out.audio
```

`oj tell song.oj set rec.gate 1`, then `set rec.gate 0`: the take is kept and named.
