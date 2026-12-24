# audio.brake

A tape stop: while it is held, the sound slows down and sinks until it stands still, as a tape or a record does when its motor is switched off. Let go, and the sound is back where the song is.

- `held` is the button. A pad holds it for as long as it is pressed, however softly.
- `time` is how long the sound takes to stand still. A quarter of a second is a short dip, two seconds end a song.
- Once it stands there is silence until it is let go.
- It takes mono or stereo and gives what it got. Not held, it is the sound itself, with no delay.

```
node keys  keys.in
node synth audio.poly
node pedal midi.in cc=64
node stop  audio.brake time=0.8
node out   audio.out
wire keys.notes  -> synth.notes
wire synth.audio -> stop.audio
wire pedal.control -> stop.held
wire stop.audio  -> out.audio
```
