# audio.duck

Makes one sound step back while another is heard: a pad that pumps under the kick, music that goes down when somebody speaks. This is what a compressor's sidechain is used for.

- `audio` is the sound that steps back, `by` the one it makes room for. `by` is only listened to, so it needs a wire of its own to the speaker.
- `depth` is how far it goes down: 1 is silence.
- `release` is how long it takes to come back. A quarter of a second pumps at 120 beats a minute, a whole one is for speech.
- `level` is how loud `by` has to be to count. Turn it up when something soft in it sets this off.
- With nothing in `by` the sound passes exactly as it is.
- Without a kick, a `ctl.cycle` wired into the `gain` of an `audio.gain` pumps on every beat of the song.

```
node beat ctl.pulse rate=2
node four note.steps s1=36 s2=36 s3=36 s4=36
node kit  audio.drums
node pad  audio.saw freq=110 level=0.3
node pump audio.duck depth=0.9 release=0.25
node both audio.mix
node out  audio.out
wire beat.tick  -> four.step
wire four.notes -> kit.notes
wire pad.audio  -> pump.audio
wire kit.audio  -> pump.by
wire pump.audio -> both.a
wire kit.audio  -> both.b
wire both.audio -> out.audio
```
