# picture.file

A picture from a file the patch keeps: a photo, a scan, a drawing, a picture made elsewhere. The file is a blob, kept beside the patch by its hash like a sample, and the node gives the picture it holds. The host provides this kind; it has no `kind.rs`.

- **Which files.** PNG (8 or 16 bits, not interlaced, as `oj make` reads one) and JPEG (baseline and progressive, colour, grey and CMYK). Colour profiles are not read: the colours are taken as sRGB.
- **Upright.** A photo is turned as its EXIF orientation says (a phone stores a photo as its sensor saw it and says how to turn it), in a JPEG and in a PNG's `eXIf` chunk. `said` names the orientation it followed.
- **At most 4096 a side.** A larger picture is made smaller to fit, its proportions kept, each new pixel the average of the ones it covers: a 48 MP photo becomes 4096 by 2731, 64 MiB of pixels, which a kind's memory holds with room and a worker is sent in a moment. The file itself is kept whole in the blob. A picture of 4096 or less a side is given pixel for pixel, so a picture kept as a PNG file gives back exactly the picture it was.
- **Limits.** A file of at most 256 MiB (what a blob holds), at most 65,535 pixels a side and 8192 by 8192 (about 67 million) pixels in all, both read from the file's header before any pixel is made. Reading takes memory beside the picture: about 210 MB for a 48 MP baseline JPEG, 300 MB for a progressive one (450 MB at full colour resolution), and up to 790 MB for a PNG at the limit with 16 bits a sample. A file that breaks one, is cut short, is damaged or is not a PNG or JPEG gives one line: the node's `said` is `cannot read it: <why>`, a served patch says `failed node '<node>' cannot read its file: <why>` to its clients, and `oj make` fails with it and runs no job after it. (One damage the decoder cannot see: a JPEG whose pixel data was cut and that was given its end marker again reads whole, the missing part filled in, as most readers do.)
- **When a file cannot be read** the picture holds what it gave before, as a value does when its node fails, so a generator it leads to is not asked again for nothing. No file, or a file whose bytes are not here yet, gives no picture, and a job the picture leads to is not asked until the bytes come: on another computer, a generator does not run from its words alone before the photo arrives.
- **Beside the engine.** In a served patch the file is read, checked, decoded and made into a picture on threads of their own, so a large photo never holds up the sound; the node gives its picture a moment later (a 48 MP JPEG: 0.6 s baseline, 1.1 s progressive). The same file set again is known by its hash and not decoded again. While a file is being read, no job is asked: the picture is on its way, and a job asked now would be asked again for it. `oj render` and `oj make` wait for it, as for a job.
- **In a page** the browser reads the file, away from the sound: every format it can show (WebP, AVIF and GIF too, the first frame), turned upright, at most 2048 a side. `said` gives the size alone. An engine on a computer reads PNG and JPEG only, so keep to those for a patch that goes to both.

`said` says what was read: `JPEG 6000x4000, turned upright (EXIF 6), made 2731x4096 to fit 4096`.

```
node photo picture.file
node gen   picture.codex prompt="the same person, in a red coat"
wire photo.picture -> gen.image
```

```bash
oj blob add song.oj portrait.jpg photo.file     # keep the photo beside the patch and set it
oj make picture.file file=@portrait.jpg --out upright/   # the picture alone, upright, as a PNG
```
