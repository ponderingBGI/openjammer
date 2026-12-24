# audio.tune

Puts a voice in tune while it is sung, quickly enough to hear yourself with. For one voice, or one string, at a time.

- `key` and `scale` are the notes it may sing: each one goes to the nearest of them. `all_keys` is every key of a piano. Wire a keyboard or a track into `notes` and it sings only what is held there, in any octave.
- `time` is how soon a note is where it belongs. At 0.06 the voice stays a voice: its slides and its vibrato are kept, and only what lies beside the note is moved. At 0 it jumps from key to key, the hard effect of many pop songs.
- `amount` is how much of the way it goes: at 0.5 a note that is 40 cents flat is 20 cents flat.
- What has no pitch, such as an s, a breath or a chord, goes through as it is.

```
node mic  audio.in
node tune audio.tune key=9 scale=2
node out  audio.out
wire mic.audio  -> tune.audio
wire tune.audio -> out.audio
```
