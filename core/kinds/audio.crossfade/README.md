# audio.crossfade

Goes from one sound to another, as the crossfader between two decks does: `fade` at 0 is `a` alone, at 1 `b` alone.

- On the way both are heard at equal power: in the middle each is at about 0.71, so two different songs stay as loud as one.
- A change of `fade` moves each level at the pace of `audio.out`'s fader, silence to full in 10 ms, so turning it never clicks.
- It is stereo when one of the two sounds is; a mono one is then on both sides.

```
node one  audio.saw freq=110
node two  audio.saw freq=165
node fade audio.crossfade fade=0.3
node out  audio.out
wire one.audio  -> fade.a
wire two.audio  -> fade.b
wire fade.audio -> out.audio
```
