# audio.pan

Places a sound between the left and the right of a stereo stream. `pan` runs from -1 (left) through 0 (middle) to 1 (right).

- A mono sound is placed at equal power: it is as loud in the middle as at either side, so each side carries it at about 0.71 there, at 1 on the side it is turned to and at 0 on the other. This is the old app's pan law.
- A stereo sound keeps both its sides at full level in the middle; turning pan towards one side turns the other down along the same curve, so at -1 only its left is heard, on the left, and at -0.5 its right is at about 0.54.
- A change of `pan` moves each side's level at the pace of `audio.out`'s fader, silence to full in 10 ms, so turning it never clicks.
- If the kind fails, the sound passes through in the middle, at full level on both sides.

```
node osc  audio.sine
node side audio.pan pan=-0.5
node out  audio.out
wire osc.audio -> side.audio
wire side.audio -> out.audio
```
