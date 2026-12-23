# picture.shape

Draws a circle, or a shape with 3 to 12 sides, over a picture or a plain colour.

- `size` is how much of the shorter side it fills. Wire a sound into it and the shape grows with how loud it is.
- `sides` is 0 for a circle, 3 for a triangle, 4 for a square standing on its corner, and so on; the first corner points up. `turn` turns it: 1 is once around. A number between two whole ones is the lower one.
- `soft` lets the edge fade towards the middle: at 1 it glows. The edge is never harder than a pixel.
- `behind` is the picture it is drawn on, and gives its size. Without one the shape stands on the colour `back`, `width` by `height`.
- Chain them for more shapes: the picture of one goes into `behind` of the next.
- It makes a new picture whenever an input changes, so it can move. It is no job, and nothing of it is kept.

```
node bass  audio.saw freq=55 level=0.5
node loud  audio.level low=0.3 high=1
node dot   picture.shape
node show  picture.out
wire bass.audio  -> loud.audio
wire loud.level  -> dot.size
wire dot.picture -> show.picture
```
