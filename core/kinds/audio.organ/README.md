# audio.organ

An electric tonewheel organ and its rotary speaker, as in rock, jazz and gospel: 91 wheels that never stop, nine drawbars, percussion, a scanner chorus, a tube, and a horn and a drum that turn.

```
node keys  keys.in
node organ audio.organ d1=8 drive=0.4 rotor=1
node out   audio.out

wire keys.notes  -> organ.notes
wire organ.audio -> out.audio
```

- **The drawbars** `d16 d513 d8 d4 d223 d2 d135 d113 d1` go from 0 (in) to 8 (all the way out), 3 dB a step. They are named after the pipes they stand for: `d16` is 16', `d513` is 5 1/3'. 8 8 8 0 0 0 0 0 0 is the jazz organ, all nine at 8 is the whole organ. `tone` moves them together: -1 leaves the round low ones, 1 pulls all of them out.
- All keys share the wheels, so twenty keys cost what one costs. Above the highest wheel and in the lowest octave of 16' a drawbar plays an octave nearer, as in the organ. The organ's own 61 keys are 36 to 96; every other key plays too.
- How hard a key is hit does not count. `pedal` holds notes.
- **`click`** is how sharply the nine contacts of a key close, one after another within 2 ms. 0 is soft.
- **`percussion`** adds a short knock to a note played while no other key is held: 1 is the second harmonic, 2 the third. Play detached to hear it on every note.
- **`vibrato`** goes from none at 0 to the deepest chorus at 1.
- **`drive`** is the tube: one note gets a little louder (4 dB at 1), a chord is pushed together and growls.
- **`rotor`** is the speed of the speaker: 0 slow, 1 fast. The horn follows within a second, the heavy drum takes several, as the real ones do. Put it on a pad or a pedal. **`rotary`** is how much of the turning is heard; at 0 the speaker stands still and both sides are alike.
- `bend` reaches two semitones. `transpose` counts whole semitones and holds for the notes that start after it is moved.
- A note starts on its own frame. The turning horn is up to 1 ms away from the microphones, so with `rotary` up the sound comes up to 1 ms later.
- While nothing sounds the wheels and the rotors turn on, for next to no work, so no two notes begin alike.
- There is no swell pedal in it: put `audio.gain` behind it.
