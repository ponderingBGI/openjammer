# audio.soundfont

Plays notes on a SoundFont 2 (`.sf2`) kept as stored bytes: `oj blob add song.oj FluidR3_GM.sf2 sf.font`. Choose the instrument with `bank` and `preset` (General MIDI fonts keep their drum kits in bank 128). Wire `keys.in`, `midi.in` or `note.steps` into `notes`.

- A note starts one voice for every sample the preset plays at that key and velocity, by the key and velocity ranges of the preset's and the instrument's zones. A global zone is where the other zones of its preset or instrument start from, its ranges too, and what a zone says itself replaces it; the preset's then adds to the instrument's. A stereo sample is two zones panned apart and takes two voices.
- What a zone says is followed: the sample and its address offsets, the root key (or the sample's own pitch and correction), coarse and fine tune and scale tuning, the loop and its mode (none, continuous, or until the key is let go), the volume envelope (delay, attack, hold, decay, sustain, release, and key scaling of hold and decay), the modulation envelope on pitch and filter cutoff, the modulation LFO on pitch, filter cutoff and loudness, the vibrato LFO on pitch, the low-pass with its resonance, attenuation, pan, a fixed key or velocity, and exclusive classes (a closed hi-hat stops an open one, and a note stops an earlier one of its key; the layers of one note leave each other alone).
- Loudness and timing follow the old app's SoundFont node, which played fonts through rustysynth: velocity squared, 40% of a zone's attenuation, decay and release falling 80 dB in their time, voices ending 60 dB down, and `level` 1 as loud as that node at a MIDI channel's default volume. That synth left out a modulation LFO that makes a note quieter as it rises (a negative depth on loudness); this kind follows it.
- `pedal` at 0.5 or more holds the voices whose keys come up (wire `keys.sustain` to it). `bend` from -1 to 1 bends every voice by up to `range` semitones. `transpose` moves every note's pitch, not the zone it chooses.
- Between two samples a sound is worked out from the eight around the place, as in `audio.multisample`: a line between the two dulls it and adds tones.
- 32 voices; a new one takes a free voice, or the one that started first.
- A font that is missing, cut short or not a SoundFont is silence. Setting another font stops the voices that sound.
- The output is stereo when what reads it takes stereo, otherwise the two sides mixed.

Not followed: modulators in the font (`pmod`, `imod`) beyond the velocity curve all fonts share, the reverb and chorus sends (the old node added its synth's own reverb and chorus; put `audio.reverb` after this kind instead), 24-bit samples (`sm24`), and controllers other than the pedal and bend.

**Memory and load time.** The font is copied into the kind's memory once, however many nodes play it, and nothing else is made from it: chunks are found again each block and zones are read on each note-on. The kind's memory limit is raised to 1024 MiB for this. Measured on this computer with a 206 MiB font: `oj render` took 1.1 s before the first sound, about 1 s of it checking the file's hash and reading it, and the first block (which copies it in) 0.1 s; a 6 MiB General MIDI font starts in 0.1 s. While a patch is served, the copy happens in the audio block in which the bytes arrive, so a large font arriving during play can cost a dropout once.

```
node beat  ctl.pulse rate=4
node steps note.steps s1=57 s2=60 s3=64 s4=69 length=4
node sf    audio.soundfont bank=0 preset=0
node out   audio.out
wire beat.tick   -> steps.step
wire steps.notes -> sf.notes
wire sf.audio    -> out.audio
```
