# audio.drummachine

Two analogue drum machines, worked out from what their circuits do: a deep one and a punchy one.

```
node beat  ctl.pulse rate=8
node steps note.steps s1=36 s2=42 s3=46 s4=42 s5=38 s6=42 s7=36 s8=42 length=8
node kit   audio.drummachine kit=1 drive=0.4
node out   audio.out

wire beat.tick   -> steps.step
wire steps.notes -> kit.notes
wire kit.audio   -> out.audio
```

- **`kit`** 0 is the deep one, in the manner of the Roland TR-808 of 1980: a long bass drum, a snappy snare, a cowbell of two squares and metal of six. 1 is the punchy one, in the manner of the TR-909 of 1983: a bass drum that falls in pitch behind a hard click, a noisy snare, tuned toms, gritty hats and cymbals. A hit that rings keeps its kit when this changes. No recording of either is in it, and neither is their maker's.
- The keys are those of General MIDI: 35 and 36 bass drum, 37 rim, 38 and 40 snare, 39 clap, 42 and 44 closed hat, 46 open hat, 41, 43, 45, 47, 48 and 50 six toms from low to high, 49, 52, 55 and 57 crash, 51, 53 and 59 ride, 54, 70 and 82 shaker, 56 bell. Every other key plays the drum of its place in the octave: C is the bass drum, D the snare, D# the clap, F# the closed hat, A# the open one.
- A hit sounds from its own frame on, and is at a tenth of its peak within 1 ms. It rings by itself, however long the note is.
- A drum hit again starts again, and a closed hat stops an open one: what rang is gone in 5 ms.
- A harder hit is louder and has more of an edge, as an accent does, without steps. **`touch`** is how much that counts: at 0 every hit is alike.
- **`tune`** moves all drums up or down, **`decay`** makes them ring longer or shorter, **`snap`** gives more click and noise, **`drive`** pushes all of them together through one circuit.
- The bass drum, the snare and the bell stand in the middle or near it, the toms go from left to right, the hats are a little to the right and the crash to the left.
- A silent kit costs next to nothing.
