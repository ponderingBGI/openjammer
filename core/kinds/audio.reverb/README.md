# audio.reverb

A room around the sound: the Freeverb algorithm, eight echoing combs and four all-passes on each side. It gives stereo.

- `size` sets how long the room rings before it is 60 dB down: under a second at 0, about a second at 0.5 and about ten at 1.
- `damping` makes the walls soft: the higher it is, the sooner the high notes die away.
- `mix` is how much of the room you hear: 0 is the sound alone, 1 the room alone.
- It takes mono or stereo. The room is fed from both sides together, and the two sides of the room differ a little, so even a mono sound comes out wide. The dry sound keeps its side.
- The tail always dies away, at any setting.
- The old app's reverb played back a recorded room and had only `mix`. This one is made by arithmetic, so it sounds different.
- Once its tail has died away and nothing comes in, it rests and costs next to nothing.
- A node holds 640 KiB.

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
