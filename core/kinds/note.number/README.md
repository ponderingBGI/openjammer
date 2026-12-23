# note.number

Turns the last key that went down into a number.

- With `whole` at 0 the number follows how high the key is: `low` at C2 and below, `high` at C6 and above, and in between for the keys between.
- With `whole` at 1 the white keys count: C gives `low`, D one more, E two more, in every octave, and after `high` it starts over. A black key counts as the white one below it. This is for choosing: a picture, a shape, a sound.
- It gives `first` until a note comes, and keeps the last number when the key is let go.
- The app puts one on a cable that goes from notes into a number.

```
node keys keys.in
node high note.number low=300 high=6000 first=1000
node osc  audio.saw freq=110
node lp   audio.filter
node out  audio.out
wire keys.notes -> high.notes
wire osc.audio  -> lp.audio
wire high.value -> lp.cutoff
wire lp.audio   -> out.audio
```
