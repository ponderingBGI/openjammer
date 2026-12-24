# audio.out

Where a patch is heard: on the sound card a served patch plays on, and in the file `oj render` writes. The host provides this kind; it has no `kind.rs`.

- `audio` takes mono or stereo. Several `audio.out` nodes are summed, and a render is stereo as soon as one of them gets a stereo stream.
- `volume` scales what the node gives, from 0 to 4; at 1 every sample is passed on as it is. `mute` at 1 (anything from 0.5 up) silences the node. A change of either is not a jump: the level moves to where it was sent at a steady pace, from silence to full in 10 ms, so turning or muting never clicks.
- `peak_left`, `peak_right`, `rms_left` and `rms_right` say how loud the node is, for a meter: the largest sample and the root mean square of each side over a thirtieth of a second, as plain amplitudes where 1 is full scale (20·log10 of one is its level in dB). They are measured after `volume` and `mute`, so a meter shows what is heard, and change 30 times a second, which is as often as a served patch says a watched value. A mono stream says the same on both sides. They start at 0.
- On a served patch a node can play on a sound device of its own instead of the main one, with `audio route <node> <device>`: a cue on the headphones while the mix plays on the speakers. That is this computer's choice and not the patch's; a render mixes every node as before (`core/README.md`, "A node on a device of its own").
- `volume` and `mute` belong to the patch: they are set, wired, saved and merged like any input, and a render honours them. Silencing a whole served engine for the person listening, without changing the patch, is a request of the service and not this input; the two are independent and both apply.

- While it is served, a node keeps the last minute of what it played, effects and all, before `volume` and `mute`: a stretch of it can be kept as a sound afterwards (`past`, `core/docs/service.md`). It is memory only, about 23 MB a node at 48 kHz.
- A trigger on `keep`, from a pad, a pedal or a key, keeps the last `bars` whole bars, or the last phrase with `bars` at 0. The canvas puts bars down as a loop and a phrase on the next empty pad. In a render it does nothing.

```
node osc  audio.saw freq=110
node out  audio.out volume=0.5
node show ctl.probe
wire osc.audio      -> out.audio
wire out.peak_left  -> show.a
wire out.rms_left   -> show.b
```

`oj tell song.oj watch out.peak_left` follows the meter of a served patch.
