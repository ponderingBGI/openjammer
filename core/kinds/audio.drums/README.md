# audio.drums

A drum kit played by notes: kick, snare, clap, rim, hats, toms, crash, ride, bell and shaker, all drawn from sines, squares and noise.

- The keys are those of General MIDI: 36 kick, 37 rim, 38 snare, 39 clap, 42 closed hat, 46 open hat, 41, 45 and 48 the toms from low to high, 49 crash, 51 ride, 54 shaker, 56 bell. Under 35 and over 59 each octave is a kit of its own, so any keyboard plays it: C is the kick, D the snare, D# the clap, F# the closed hat and A# the open one.
- Each drum has one voice: hit again, it starts again. The closed hat stops the open one.
- A drum rings by itself, so it does not matter how long a note is.
- `tune` moves the whole kit up or down, `decay` makes every drum ring longer or shorter, `drive` makes it denser and harder.

```
node beat  ctl.pulse rate=2
node steps note.steps s1=36 s2=42 s3=38 s4=42 length=4
node kit   audio.drums drive=0.4
node out   audio.out
wire beat.tick   -> steps.step
wire steps.notes -> kit.notes
wire kit.audio   -> out.audio
```
