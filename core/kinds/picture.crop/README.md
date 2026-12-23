# picture.crop

Keep a rectangle of the picture. The pixels keep their colour and alpha.

```
node photo  picture.fill width=64 height=64 colour=0.2,0.5,0.8
node detail picture.crop x=0.25 y=0 w=0.5 h=0.75
wire photo.picture -> detail.picture
```

The same from a terminal, with your own files:

```sh
oj make picture.crop picture=@portrait.jpg x=0.25 y=0 w=0.5 h=0.75 --out detail
```

- Measure from the top left. `x` and `w` are parts of the width, `y` and
  `h` parts of the height. The example keeps the middle half across and
  the first three quarters down.
- Each edge stops at the picture and rounds to the nearest pixel boundary.
  With no picture or no pixels between the edges, there is no output
  picture. Read `said` for what to change.
