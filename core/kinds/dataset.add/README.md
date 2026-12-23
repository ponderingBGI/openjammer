# dataset.add

Add a picture and its caption to a training set on this computer.
Prepare the set before you play. Checking and copying a large set can keep
the engine from filling the sound card's buffer in time.

```
node view picture.plasma seed=5
node set  dataset.add caption="nqzr pattern in orange and purple."
wire view.picture -> set.image
```

Leave `dataset` unwired for the first photo. For the next, wire this node's
`dataset` to the next one's `dataset`. Give each node its own `image` and
`caption`. Wire the last set to `dataset.sheet` to check the order and read
the captions. See [the example](../../examples/dataset.oj).

Each `dataset.images` value holds a plain POSIX ustar archive. In order,
it holds `0001.png`, `0001.txt`, `0002.png`, `0002.txt` and so on. The
caption file holds the text exactly as given, in UTF-8, plus a newline.
An empty caption is allowed and `said` points it out. Check for this if a
describer could not answer. `count` tells you how many pairs are in the result.

```sh
oj make dataset.add image=@field.jpg caption="nqzr horse trots past a gate." --out first
mkdir photos
tar -xf first/dataset.tar -C photos
```

Point AI Toolkit at `photos`. For several photos, make a chain in a patch.
A kind made of that patch can expose the last `dataset` for `oj make` to write.
`oj make` can write a dotted type as a file. It cannot set a dotted input
from `@file` yet.

- `size` limits the long side to 1024 pixels by default, from 256 to 2048.
  Smaller pictures keep their pixels. A larger one keeps its proportions
  and shrinks as in `picture.resize`, mixing light in proportion to opacity.
  The result is an 8-bit RGBA PNG. Its stored blocks take about 4 MiB for
  a 1024 by 1024 photo.
- If the dimensions and all four bytes of every pixel already match a
  picture in the set after resizing, `said` gives its number. The set and
  its caption stay as they were.
- With no image, or if the next pair would take the archive past 256 MiB,
  the set passes through unchanged. Read `said` for what to do.
- To append to a set made elsewhere, use the same numbered pairs in order,
  regular files only. Each PNG must be non-interlaced 8-bit RGBA, at most
  2048 pixels a side. Each caption must end in a newline. As in
  [`dataset.sheet`](../dataset.sheet/README.md), all the pictures together
  may take at most 2 GiB unpacked.
- A damaged header, file, PNG or caption gives no set, a count of zero and
  a reason in `said`. The reader checks the whole set, including captions
  and pictures after a match. It never extracts a file.
