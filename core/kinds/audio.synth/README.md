# audio.synth

A synthesizer: two oscillators, a sub and noise into a ladder filter, in stereo, sixteen notes at once. Wire `keys.in`, `midi.in` or `timeline.track` into `notes`. The seven `instrument.synth` kinds are finished sounds made of it.

```
node keys keys.in
node it   audio.synth wave=2 unison=3 sub=0.3 cutoff=900 sweep=2.5
node out  audio.out

wire keys.notes -> it.notes
wire it.audio   -> out.audio
```

The oscillators:

- `wave` slides from a sine (0) over a triangle (1) and a saw (2) to a square (3), with everything between them. `width` is how much of its turn the square is up.
- `unison` plays each note on up to seven oscillators at once. `detune` is how far the lowest is from the highest, and `spread` how far they stand apart in stereo. One alone begins each note at the same place of its wave; several begin anywhere.
- `first` and `second` are how loud the two oscillators are. The second is `interval` semitones from the first (parts of one too: 0.05 makes a slow beat) and has a unison of its own.
- `sub` is a triangle an octave below, and `noise` is white.

The filter:

- It takes off 24 dB for each octave above `cutoff`. `resonance` lifts what is at the cutoff, and at 1 the filter sings by itself, about in tune with `cutoff`. `drive` pushes the sound harder into the filter, which rounds and thickens it.
- `follow` moves the cutoff with the keys (1: as far as they go, from middle C). `tone` moves it by two octaves each way: a knob to play with.
- `sweep` is how many octaves the filter opens with each note, by an envelope of its own: `filter_attack`, `filter_decay`, `filter_sustain`.
- `touch` is how much the strength of a key counts, for the loudness, the cutoff and the sweep together. At 0 all keys are alike.

Over time:

- `attack` is the time to the top. `decay` and `release` are the times in which all but a hundredth of the way is gone, as a capacitor empties.
- `rate` is the speed of one slow wave for each note. `vibrato` is how far it moves the pitch, and comes in over `onset` seconds. `wobble` is how far it moves the filter, on the right side a little later than on the left as far as `spread` goes.
- `glide` is the time from one pitch to the next. With `mono` one voice plays the last key held and goes back to the one before it when that is let go. Keys that overlap are one line: it glides and the envelopes go on. A key after a gap begins at its own pitch.
- `pedal` at 0.5 or more holds the notes whose keys come up. `bend` from -1 to 1 moves all by up to `range` semitones.

Good to know:

- A note begins on its own frame. A key struck again while it still sounds rises from where it is. With sixteen sounding, the quietest that dies away, or else the oldest, fades in 5 ms to make room.
- Each voice is a cent or so off, and drifts, as an analogue one does. A render is the same each time.
- It works at twice the sample rate inside, and is 0.3 ms late for it. With all in tune, what the waves leave between their own partials is 79 dB under the note at the highest C of a piano.
- With no voice sounding, the output is exactly silent and costs next to nothing.
