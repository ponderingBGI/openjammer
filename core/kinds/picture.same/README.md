# picture.same

Compare two decoded pictures locally, without a service or a trained model.

```
node source picture.fill width=8 height=8 colour=1,0,0
node take   picture.fill width=8 height=8 colour=1,0,0
node check  picture.same
wire source.picture -> check.a
wire take.picture   -> check.b
```

The same from a terminal, with your own files:

```sh
oj make picture.same a=@source.png b=@take.png --out comparison
```

1. Check `valid` first. It is 1 only with both pictures. Missing input gives
   zero on every output. Treat that as an incomplete check.
2. `same` is 1 only when the dimensions and every RGBA byte match. File
   metadata and encoding differences do not count. To reject a pixel copy,
   use this output, even when `similarity` rounds to 1.
3. `similarity` is a hint for reviewing near copies. It is 1 minus the
   mean absolute difference of the sRGB channels on a scale of 0 to 1.
   For transparent pictures, differences in opacity count at least as much
   as differences in colour premultiplied by opacity. For different sizes,
   compare the nearest pixel at each cell centre of a common grid, using
   the smaller width and smaller height.

A high score can come from a similar background. This does not identify
anyone, match poses, find crops, or judge the quality of a picture.
