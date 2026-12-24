# audio.pan

Places a sound between the left and the right of a stereo stream. `pan` runs from -1 (left) through 0 (middle) to 1 (right).

- In the middle a sound goes through as it is, at full level on both sides, mono or stereo: putting a pan behind an instrument never makes it quieter.
- Turning pan towards one side turns the other down along a quarter of a sine: at -1 only the left is heard, on the left, and at -0.5 the right is at about 0.54.
- A change of `pan` moves each side's level at the pace of `audio.out`'s fader, silence to full in 10 ms, so turning it never clicks.
- If the kind fails, the sound passes through in the middle, at full level on both sides.

```
node osc  audio.sine
node side audio.pan pan=-0.5
node out  audio.out
wire osc.audio -> side.audio
wire side.audio -> out.audio
```
