# audio.reverb

A room around the sound. It gives stereo.

Eight delay lines feed each other, and each gets a little longer and shorter all the time, so the echoes soon come too thick to be told apart and no pitch rings out of the tail.

- `size` sets how long the room rings before it is 60 dB down: under a second at 0, about a second at 0.5 and about ten at 1.
- `damping` makes the walls soft: the higher it is, the sooner the high notes die away.
- `mix` is how much of the room you hear: 0 is the sound alone, 1 the room alone.
- It takes mono or stereo. The first echoes keep their side, the room after them is wide, also from a mono sound. The dry sound keeps its side.
- The tail always dies away, at any setting.
- `size` and `damping` mean what they did in Freeverb, which it was until December 2026: a song's room rings as long and is as loud as before, without the metal in its tail.
- Once its tail has died away and nothing comes in, it rests and costs next to nothing. The echoes sway on meanwhile, so that each track of a song, rendered alone, rings as it does in the whole.
- A node holds 800 KiB.

```
node beat  ctl.pulse rate=1
node steps note.steps s1=60 s2=64 s3=67 length=3
node voice audio.pluck decay=0.3
node room  audio.reverb size=0.8 mix=0.4
node out   audio.out
wire beat.tick   -> steps.step
wire steps.notes -> voice.notes
wire voice.audio -> room.audio
wire room.audio  -> out.audio
```
