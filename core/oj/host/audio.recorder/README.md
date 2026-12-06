# audio.recorder

Records a stream into stored bytes: a WAV file of 32-bit floats at the patch's rate, mono or stereo as the stream is, named by its hash like any `blob:` constant, so that `audio.sample` plays it. The host provides this kind; it has no `kind.rs`.

- **Start and stop.** A trigger on `start` begins a take on its own frame, and one on `stop` ends it on its frame; a stop and a start on the same frame end one take and begin the next. `gate` does the same as a level: a take begins on the first frame of the block in which it rises to 0.5 or more and ends on the block in which it falls below. A `start` while a take is recording changes nothing, nor does a `stop` while none is.
- **Bounded.** A take is at most `seconds` long (60 when not set, up to 600) and ends by itself there. Its memory is made once, for that length, when it begins; nothing is made while it records.
- **The take.** When a take ends, its WAV file is made off the audio clock and handed on on `take` at the node's next run: the bytes and nothing else, as a wire hands on any blob, so `wire rec.take -> player.sample` plays the newest take. `recording` is 1 while a take records, and `length` its length so far in seconds, or that of the last take.
- **Kept beside the patch.** A served patch keeps every take in `song.oj.blobs/`, under its hash, as soon as it is made, and tells every client `recorded <node> blob:<hash>:<node>.wav <seconds>`: set an input to that constant to keep the take in the patch (`set player.sample blob:...`). `oj blob gc` removes a take that nothing names. A take still recording when the service stops is lost.
- **In a render** a take is made at once, on the frame it ends, so a render gives the same bytes each time, and one still recording at the end of the render is ended there. When a path of the patch is late (a plugin, `audio.convolution`), the recorder hears its stream that late, as every node that ends a path does, and a render leaves those first frames out of a take as it leaves them out of its sound. `oj render <patch> --takes DIR` writes each as `DIR/<node>-<n>.wav`; without it the render says each take's length and hash.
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
