# picture.sheet

Place up to four photos in a row, left to right in port order. Use genuine
photos of one subject, then wire `picture` to a generator's reference port.

```
node front   picture.fill width=64 height=96 colour=0.8,0.6,0.5
node profile picture.fill width=48 height=96 colour=0.5,0.4,0.3
node views   picture.sheet height=96 gap=8
wire front.picture   -> views.image
wire profile.picture -> views.image2
```

The same from a terminal, with your own files:

```sh
oj make picture.sheet image=@front.png image2=@profile.jpg height=512 gap=16 --out views
```

- Empty inputs are skipped. `count` says how many pictures made it into the
  sheet. With none the count is zero and there is no picture.
- `height` limits the height of each view. Each also gets at most an equal
  share of the 4096 pixel width limit, after the gaps. A photo keeps its
  proportions down to the nearest pixel, with no stretching or enlargement.
  Shorter views sit in the middle of the row. Space between photos is white.
- A reduced view averages neighbouring pixels in linear light with alpha
  weighting. Original sizes retain their RGBA pixels. This is a local sandbox
  job with no network access. A generator wired after it has its own permissions.
