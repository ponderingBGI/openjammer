# audio.click

A metronome: a short tone on each trigger, louder and a fifth higher on the first beat of a bar.

- `click` follows the patch's transport without a wire (`from=ctl.transport.click`): put a `ctl.transport` and an `audio.click` in a patch and it clicks. The transport's `click` output fires on every beat of its meter while it plays and while it counts in, carrying the beat's number in its bar, so a trigger of 1 is the first beat. Wire `click` by hand to follow something else, such as a `ctl.pulse`, or one transport of two.
- `level` is the loudness of the first beat; the others are `level / accent`. Set `level` to 0 to silence the metronome.
- `pitch` is the tone of the other beats; the first beat is 1.5 times higher. `length` is how long a click lasts: it starts at its peak on the trigger's frame and falls in a straight line to silence.

```
node clock ctl.transport bpm=96 per_bar=3
node click audio.click
node out   audio.out
wire click.audio -> out.audio
```
