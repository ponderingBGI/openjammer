# audio.compressor

Evens a sound out: what is louder than `threshold` is turned down, so soft notes and loud ones come closer together, and a voice or a bass keeps its place in the mix.

- `threshold` is where it begins, in decibels under full level: -18 catches most of a sound, -6 only its peaks.
- `ratio` is how hard it presses. At 4 a sound that is 4 dB over the threshold comes out 1 dB over it. At 20 it is nearly a wall. It comes in gently, over the 6 dB around the threshold.
- `attack` is how fast it takes hold. A slow one, 0.03 s, lets the front of a drum through and gives it punch. A fast one, 0.001 s, catches it.
- `release` is how fast it lets go.
- The whole is turned up again by what a sound of the usual loudness, with peaks at -12 dB, loses. So it stays about as loud as it was and there is no knob to make up for it. A sudden sound that comes before the attack takes hold is never lifted over full level by that.
- It takes mono or stereo and gives what it got. Both sides are turned down together.
- To make one sound step back for another, a pad for a kick, use `audio.duck`.

```
node beat  ctl.pulse rate=2
node steps note.steps s1=36 s2=48
node bass  audio.string
node even  audio.compressor threshold=-24 ratio=4
node out   audio.out
wire beat.tick   -> steps.step
wire steps.notes -> bass.notes
wire bass.audio  -> even.audio
wire even.audio  -> out.audio
```
