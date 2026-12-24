# audio.cue

What one person hears in their headphones and the room does not: the next song before it comes in, a click. The host provides this kind; it has no `kind.rs`.

- It plays only on an output of its own, which `audio route <node> <device>` names on this computer: another sound card, or other outputs of the same one, such as `M4 (USB) 3+4`.
- **The room never hears it.** Without a route it is silent, and so it is while its output is unplugged, and where its output is the one the patch plays on. An `audio.out` with a route of its own is heard on the main output again once the route goes; this one is not.
- It is in no render, `audio.recorder` with nothing wired into it does not hear it, and it does not count as a speaker of the patch.
- `audio`, `volume` (up to 2), `mute` and the four levels are those of `audio.out`. The levels show what goes into it, also while nobody hears it.
- In a page it is silent: a browser plays on one output.

```
node song  audio.player
node phones audio.cue
wire song.ears -> phones.audio
```

A song has an output for this, `ears`: a trigger on its `listen` plays it there in time with the room, and the song itself still comes in from its start.

`oj tell set.oj audio route phones "Headphones"` puts it on the output of that name, as `devices` lists it.

The headphone jack of some cards plays what outputs 1 and 2 do, as on a MOTU M4. There the room goes to the next two, `audio device "M4 (USB) 3+4"`, and the cue to the card's own name, `audio route phones "M4 (USB)"`.
