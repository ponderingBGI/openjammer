# audio.in

What a sound card's input takes, a microphone or a line, heard in a served patch. The host provides this kind; it has no `kind.rs`.

- **Hearing is asked for.** A served patch hears an input only when it is started with `--input <name>`: `default` for the computer's default input, a name (or a part of one) that `oj devices` lists after `input`, or `null`, which hears silence on a card's clock. `--input-file FILE.wav` plays a file in time in place of a card, for tests and for trying a patch without a microphone. Without any of these, and in a page, the node is silent. A render hears silence too, and says so, unless it is given `--input-file FILE.wav`, which it hears from its first frame, sample for sample.
- **One input for the patch.** Every `audio.in` node hears the same device; `channel` picks which of its channels, counted from 1. `audio` is that channel, mono. `stereo` is that channel and the next, as left and right; a device with one channel is heard on both sides. A channel the device does not have is silent.
- **Mute.** `mute` at 0.5 or more fades both outputs to silence, and back when it falls again. It is an input like any, so a pad or a pedal can press it between songs.
- **The rate is the patch's.** The input is opened at the rate the patch runs at (the output device's, or `--rate`). An input that cannot take sound at that rate, or a file at another, is refused with what it takes: nothing is resampled.
- **When it is heard.** The engine takes one block of the input before it makes each block of the patch. It starts once the input has gathered a period of its own, one of the output's and a block (about 14 ms at 48 kHz with the default latency), and keeps about that much in hand. What is played back is late by that plus the output's latency: the round trip. `oj tell <patch> audio` says it in its `input` line as `behind` (frames) and `latency_ms`.
- **Two clocks.** An input and an output on two devices run on two clocks, which never agree exactly. The engine keeps the input's ring at the level it found in its first quarter second, and when the level drifts it reads a little faster or slower, by linear interpolation and by at most half a percent, until the level is back; then it reads frame for frame again. On one clock (one card both ways, or the null devices) every sample passes untouched. A file or the null input, with the null device or none to play on, all keep the computer's time: there is no drift to follow, so the engine never reads them faster or slower, and a thread held up for a moment moves nothing between two frames. `drift_ppm` in the `input` line says how fast it reads now. When the engine was held up (a job, a compile) and the input piled up, the extra is left out at once, counted in `skipped`, so the delay does not stay; when it finds too little, the block is silent and counted in `short`; what the device took while the ring was full is counted in `dropped` and said once a second.
- **A device that goes away** is looked for again every second, as on the output side: meanwhile a stand-in hears silence on the same clock, so the patch and its time go on, and every client is told `problem the sound input ... was lost`. When it is back it is heard again.
- `peak` and `rms` meter `audio`, 30 times a second, as plain amplitudes where 1 is full scale.

```
node mic  audio.in channel=1
node echo audio.delay time=0.3 mix=0.3
node out  audio.out
wire mic.audio  -> echo.audio
wire echo.audio -> out.audio
```

`oj serve song.oj --play --input default` plays it on the default card and hears the default input.
