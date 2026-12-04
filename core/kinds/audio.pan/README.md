# audio.pan

Places a mono sound between the left and the right of a stereo stream. `pan` runs from -1 (left) through 0 (middle) to 1 (right).

- Equal power: the sound is as loud in the middle as at either side, so each side carries it at about 0.71 there.
- `pan` is followed smoothly over each block, so turning it does not click.
- If the kind fails, the sound passes through in the middle, at full level on both sides.

```
node osc  audio.sine
node side audio.pan pan=-0.5
node out  audio.out
wire osc.audio -> side.audio
wire side.audio -> out.audio
```
