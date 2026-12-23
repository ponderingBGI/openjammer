# ctl.cycle

A wave between `low` and `high` that takes so many `beats`, in time with the song: a filter that wobbles on every beat, a pad that swells over eight bars, a bass that ducks under the kick.

- `shape` is 0 for a round wave that is lowest on the beat, 1 for a rise, 2 for a fall, 3 for on and then off.
- `position` and `bpm` follow the patch's `ctl.transport` with no wire. While the song plays the wave is where the song is, after a seek, a loop or a change of tempo too. While it stands still the wave goes on at the song's tempo, so it is heard when somebody just plays.
- With no transport it goes at `bpm`.
- It publishes one number per block. `ctl.lfo` is the wave that keeps a rate of its own.

```
node clock  ctl.transport bpm=126
node wobble ctl.cycle beats=1 low=300 high=2800
node osc    audio.saw freq=55
node lp     audio.filter resonance=4
node out    audio.out
wire osc.audio    -> lp.audio
wire wobble.value -> lp.cutoff
wire lp.audio     -> out.audio
```
