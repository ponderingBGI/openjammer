# picture.resize

Make a picture at a new size. Set `width` and `height` in pixels.

```
node photo  picture.fill width=96 height=64 colour=0.2,0.5,0.8
node square picture.resize width=32 height=32 fit="cover"
wire photo.picture -> square.picture
```

The same from a terminal, with your own files:

```sh
oj make picture.resize picture=@portrait.jpg width=512 height=512 fit=cover --out square
```

- Leave one side at 0 to keep the proportions. Leave both at 0 to keep
  the original size. If a side would exceed 4096 pixels, both sides
  shrink together to fit that limit.
- With both sides set, `contain` centres the whole picture and leaves
  clear space around it. `cover` fills the frame and crops equally from
  opposite edges. `stretch` changes the proportions to fill the frame.
- Smaller pictures use area averages. Larger ones use bilinear
  interpolation. Both mix colours in linear light, weighted by opacity.
- If there is no output picture, read `said`. Connect a picture and
  choose `contain`, `cover` or `stretch` for `fit`.
