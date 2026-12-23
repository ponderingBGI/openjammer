# picture.mask

Draw a white box or ellipse on black. The `mask` is an opaque greyscale
picture the size of the input. Only the size is used.

```
node photo     picture.fill width=64 height=96 colour=0.5,0.5,0.5
node selection picture.mask x=0.25 y=0.1 w=0.5 h=0.6 shape="ellipse" feather=0.05
wire photo.picture -> selection.picture
```

The same from a terminal, with your own files:

```sh
oj make picture.mask picture=@portrait.jpg x=0.25 y=0.1 w=0.5 h=0.6 shape=ellipse feather=0.05 --out selection
```

- Set the rectangle as for `picture.crop`. Measure `x` and `w` in parts of
  the width, `y` and `h` in parts of the height, from the top left. An
  ellipse fits the clipped rectangle. An empty rectangle gives black.
- `feather` softens the edge inwards, from 0 for a sharp edge to 0.25 for
  a quarter of the picture's shorter side. A narrow shape may stay grey.
- If there is no mask, read `said`. Connect a picture and choose `box`
  or `ellipse` for `shape`.
- Face detection and segmentation masks will come later in a worker.
