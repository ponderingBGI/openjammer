# audio.slicer

Chops a sample into pieces at the hits of its beat and plays one per key or pad, as people do with a break or a phrase they have just recorded.

- `sample` takes what `audio.sample` takes: a WAV file of 16-bit whole numbers or of 32-bit floats, mono or stereo, at any sample rate.
- `slices` is how many pieces there are at most.
- `hits` is when the hits of the sample begin, in seconds and the strongest first: `hits="0 0.5 0.25"`. One piece begins at the start and one at each of the strongest hits, so more `slices` give weaker hits a piece of their own. The interface writes it when a sample is put in, with what `wave <hash>` finds.
- Without `hits`, or with `even` on, the pieces are of the same length: a loop of two bars in 16 pieces is cut at every eighth note.
- `first` is the key of the first piece, 36 (C2), where the pads of most controllers begin. The keys past the last piece begin again at the first, so every key of a keyboard plays one.
- `start` and `end` crop the sample first, as parts of its length: the pieces are cut from what is left.
- A piece plays to its own end. With `held` on it stops when its key is let go.
- With `cut` on a piece stops the one before it, as on a drum machine's pads; off, up to eight sound together.
- `speed` plays the pieces faster and higher, or slower and lower. How hard a key is hit is how loud its piece is, and `level` scales them all.
- A piece comes in and goes within 1 ms and never clicks. Pieces played one after the other in time are the sample as it was.

```
node pads keys.in
node chop audio.slicer slices=16 sample=blob:e64574dc2c2eb8c2c4ef6d42daae2751d37c9d46055a51ebb98cdf836b316d0c:kick.wav
node out  audio.out
wire pads.notes -> chop.notes
wire chop.audio -> out.audio
```
