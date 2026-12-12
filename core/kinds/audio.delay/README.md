# audio.delay

An echo: plays the sound again `time` seconds later, and again and again as `feedback` sends each echo back in.

- `feedback` is how much of each echo comes back: 0 gives one echo, 0.5 halves each one, 0.9 rings for a long time. It stops below 1, so the echoes always die away.
- `mix` is how much of the echo you hear: 0 is the sound alone, 1 the echo alone.
- A new `time` is reached over about 50 ms. The pitch bends while it glides, as on tape, and it never clicks. A large jump bends it far for that moment: from 0.05 s to 0.4 s, the echo runs backwards.
- It holds 2 seconds at sample rates up to 131 kHz. Above that the longest time is shorter.
- It takes mono or stereo and gives what it got. A node holds 2 MiB, so a kind of 256 MiB fits about a hundred of them.

```
node beat  ctl.pulse rate=1
node steps note.steps s1=60
node voice audio.pluck decay=0.2
node echo  audio.delay time=0.375 feedback=0.5 mix=0.4
node out   audio.out
wire beat.tick   -> steps.step
wire steps.notes -> voice.notes
wire voice.audio -> echo.audio
wire echo.audio  -> out.audio
```
