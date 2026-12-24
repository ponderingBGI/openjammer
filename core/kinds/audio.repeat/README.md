# audio.repeat

A beat repeat, also called a stutter or a loop roll: while it is held, the last piece of the sound goes round and round, in time with the song. Let go, and the song is where it would have been without it.

- `held` is the button. A pad holds it for as long as it is pressed, however softly.
- `length` is how long the piece is, from four beats down to an eighth of one. It lies on the song's beats: what is repeated is the piece of the song you are in, from its next line on. Who presses a moment before a line means that line.
- A shorter `length` while it is held cuts the piece smaller, which is how a roll before a drop is built. A longer one is heard from the next press on.
- `playing`, `position` and `bpm` follow the patch's `ctl.transport` with no wire. While the song stands still the piece begins with the press, at the song's tempo.
- A piece is five seconds at most at 96 kHz and nearly eleven at 48 kHz; one that would be longer is halved.
- It takes mono or stereo and gives what it got. Not held, it is the sound itself, with no delay.

```
node keys  keys.in
node synth audio.poly
node pedal midi.in cc=64
node roll  audio.repeat length=4
node out   audio.out
wire keys.notes  -> synth.notes
wire synth.audio -> roll.audio
wire pedal.control -> roll.held
wire roll.audio  -> out.audio
```
