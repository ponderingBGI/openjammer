# note.colour

Gives each chord a colour. The same chord has the same colour wherever on the keyboard it is played, and another chord has another.

- The twelve keys of an octave stand round the circle of hues, C at red. A chord takes the hue its notes point to together. Notes that begin within 60 ms are one chord.
- The colour stays when the keys are let go, until the next chord. Before the first note it is `first`.
- This is what stands on the cable when notes are put into a colour's socket on the canvas; there it is no card.

```
node keys  keys.in
node tint  note.colour
node dot   picture.shape
wire keys.notes  -> tint.notes
wire tint.colour -> dot.colour
```
