# audio.master

The last thing a song goes through: it makes all of it louder without letting it break, says how loud it is, and plays a finished song beside it to compare with.

- `gain` turns the song up or down, in decibels. What would go over `ceiling` is turned down for a moment instead of being cut off: the way down is ready when the peak comes, a single hit is let go within a twentieth of a second, a loud stretch more slowly. Peaks that lie between two samples are looked for as well, which is what a player or an MP3 makes of them.
- With no gain and nothing over the ceiling, the sound passes exactly as it is.
- `loudness` is how loud the song is now, in LUFS as ITU-R BS.1770 measures it (the last 0.4 seconds; -70 is silence), after the gain. A sound of one side counts as heard on both. Streaming services play songs at about -14.
- `down` is how many decibels are being taken away now.
- `peak` is the loudest the song was in the last twentieth of a second, after the gain and before anything is taken away, in decibels: over `ceiling` it is held down. -120 is silence.
- `against` is the finished song. It goes past `gain` and past the limiter. `compare` lets it be heard in place of the own song, over a hundredth of a second, and as loud as the own song: both are measured all the while, without their silences and soft places, and a tally forgets what lies more than half a minute or so back. The louder of two songs always seems the better one, so this is what makes comparing them fair. One that is softer is only made as loud as fits without breaking. A song beside that has not played for a second yet is heard as it is. Half a second after it ends, and with nothing wired in, the own song is heard again, so that `compare` left on never silences what is played.
- The sound comes out 64 frames later, 1.3 ms at 48 kHz.
- If the kind fails, the sound passes through unchanged.

```
node song   audio.saw freq=110 level=0.3
node other  audio.sine freq=220 level=0.9
node master audio.master gain=6
node out    audio.out
wire song.audio   -> master.audio
wire other.audio  -> master.against
wire master.audio -> out.audio
```
