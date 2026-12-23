# dataset.sheet

See the pictures and captions of a training set on this computer.
Preview full-size sets before you play. Decoding all the photos can keep
the engine from filling the sound card's buffer in time.

```
node view picture.plasma seed=5
node set  dataset.add caption="nqzr pattern in orange and purple."
node grid dataset.sheet
node show picture.out
wire view.picture -> set.image
wire set.dataset  -> grid.dataset
wire grid.picture -> show.picture
```

Wire in the `dataset.images` from the last `dataset.add`. Each picture gets
one square, from left to right, then down the page. `columns` is the number
across (6 unless set, from 1 to 12). With fewer photos the sheet is just
wide enough for them. `side` sets the square's side in pixels (192 unless
set, from 64 to 512).

- Each photo fits in its square, centred, in its own proportions. Smaller
  photos keep their pixels. The space around them and any unused squares
  are transparent. If the whole sheet would exceed the picture limit,
  the squares shrink together and `said` gives the size used.
- `said` gives the count, then each number and the first 80 characters of
  its caption. Line breaks in a caption become spaces here. The set stays
  as it was. An empty set gives no picture and says `0 pictures`.
- Sets from other tools need the same uncompressed POSIX ustar layout,
  with numbered files at the top level, each PNG followed by its UTF-8
  text file. The reader takes non-interlaced 8-bit PNGs up to 4096 pixels
  a side, including those with fixed or dynamic Huffman compression.
  It checks the chunks and the zlib checksum, and decodes one photo at a
  time. A damaged set gives a reason in `said` and no partial picture.

Both dataset jobs run in the sandbox, without a worker or network access.
They stop reading a set whose photos would take more than 2 GiB together
as RGBA rows with a filter byte per row. That leaves room for 30 photos of
4096 by 4096 pixels from another tool.
