# audio.pitch

Plays a sound higher or lower while it is played, at the same speed: an octave under a guitar, an octave over a voice, a bass out of a guitar.

- `shift` is how far, in half tones, `fine` a little more or less, in cents. With `fine=8`, no `shift` and `mix=0.5` a sound is doubled.
- `mix` is how much of the copy you hear: 1 is the copy alone, 0.5 both, as on an octave pedal. It is as loud as what came in.
- The copy is read faster or slower than the sound comes in, and jumps back into step where the wave fits itself best. One note at a time stays clean, down to the low B of a five-string bass. A chord gets a little rough, the more the further it is moved.
- The copy is late, most often by 5 to 20 ms and never by more than 40. The sound itself is not. For drums, or where chords must stay smooth, a plugin that takes its time does better.
- Formants move with the pitch: a voice an octave up is a small one.
- It takes mono or stereo and gives what it got. Both sides jump together, so a stereo picture stays where it is.

```
node keys  keys.in
node synth audio.poly
node oct   audio.pitch shift=-12 mix=0.5
node out   audio.out
wire keys.notes  -> synth.notes
wire synth.audio -> oct.audio
wire oct.audio   -> out.audio
```
