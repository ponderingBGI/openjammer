# audio.width

Makes a stereo sound narrower or wider by mid and side. The middle is what the two sides share and the side is what tells them apart; `width` scales the side and leaves the middle alone.

- `width` 0 is mono: both sides carry the middle. 1 leaves the sound as it is. 2 doubles the side, so what was a little left of centre moves further out.
- The width glides to a new setting in about 5 ms, so turning it never clicks.
- A mono sound has no side, so width changes nothing about it. The compiler puts `audio.widen` in front of a mono input.
- At widths above 1 a sound panned hard to one side reaches the other side out of phase; listen in mono before you use a wide setting on a whole mix.
- If the kind fails, the sound passes through unchanged.

This is the old app's Width node (`builtin.width`): the same formula and the same 5 ms smoothing.

```
node osc   audio.saw freq=110 level=0.4
node side  audio.pan pan=-0.8
node wide  audio.width width=0.5
node out   audio.out
wire osc.audio  -> side.audio
wire side.audio -> wide.audio
wire wide.audio -> out.audio
```
