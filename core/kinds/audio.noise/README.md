# audio.noise

Noise, to shape into wind, sea, a riser or the breath in a synth.

- `colour` 0 is white, bright as a hiss; 1 is pink, even to the ear as rain; 2 is brown, deep as a waterfall far off.
- All three are as loud to the ear at the same `level` (measured by ITU-R BS.1770). The deeper ones need more room for that: brown noise goes past full scale above a `level` of about 0.28.
- The two sides have nothing to do with each other, so it is all around you. Every `audio.noise` plays the same row of chance numbers from its start, so two that start together are one that is twice as loud.

```
node noise audio.noise colour=1 level=0.3
node wind  audio.filter mode=2 cutoff=600 resonance=2
node slow  ctl.lfo rate=0.15
node far   ctl.scale low=300 high=1500
node out   audio.out
wire noise.audio -> wind.audio
wire slow.value  -> far.value
wire far.value   -> wind.cutoff
wire wind.audio  -> out.audio
```
