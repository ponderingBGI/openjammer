# light.show

Light that moves with the song: a picture with one pixel for each lamp, for `light.out` or for a screen.

- **`look`** is how the lamps move: `still`, `breathe` (slowly up and down), `pulse` (bright on the beat), `swap` (every second lamp gives the next its colour), `chase` (one after another) and `wave` (the second colour goes through the row).
- **`hue`** is the first colour, a turn of the colour wheel from red over yellow, green, blue and back, and **`spread`** how far on the second one is: 0 is one colour, 0.5 its opposite.
- **`speed`** is how many beats a step takes. It takes twice as many, and twice again, where it would come faster than three times a second: faster flashes can harm people.
- **`change`** is after how many bars the colours go on to the next two; with 0 they stay. The colours of a bar are the same each time the song is played.
- **`singer`** is how many lamps, from the first, keep a steady warm white. `level` leaves them on, so `level=0` is all dark but the singer.
- **`fade`** is how long a new look or new colours take to come.
- It follows the patch's `ctl.transport` with no wire. While that stands still, or without one, it goes on at the last tempo.
- Every input is a number, so a knob or a pad can hold it, `ctl.morph` can go from one mood to another, and an automation lane of the song gives each part its look.
- No look goes all dark by itself.

```
node show  light.show look=4 hue=0.6 lamps=6 singer=1
node lamps light.out
wire show.picture -> lamps.picture
```
