# audio.vocoder

Makes a synth speak: what is said into `voice` is heard with the notes and the colour of `synth`, the robot voice.

- Both are cut into the same 18 bands, and each band of the synth gets as loud as that band of the voice is. A synth with many overtones, such as a saw, speaks clearest, and chords do too.
- It is silent while the synth is, and while nobody speaks.
- `shift` moves the bands of the synth, in semitones: up sounds smaller, down larger.
- `consonants` lets the highest part of the voice itself through, for an s and a t.
- `release` is how long a band rings after the voice; long makes the words flow into each other.
- Use headphones, or the microphone hears the speaker.

```
node mic   audio.in
node keys  keys.in
node saws  audio.poly
node robot audio.vocoder
node out   audio.out
wire keys.notes  -> saws.notes
wire mic.audio   -> robot.voice
wire saws.audio  -> robot.synth
wire robot.audio -> out.audio
```
