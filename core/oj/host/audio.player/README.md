# audio.player

Plays a whole song, or a loop, from a sound file as it is, in time with the patch's transport. The host provides this kind; its code is the `oj-player` crate, which the `oj` host and the core in a page both run, and its manifest is `oj-player/kind.oj`.

**What it plays.** The `song` input holds the bytes of a file kept beside the patch (`oj blob add <patch> <file> <node>.song`): MP3, FLAC, WAV and AIFF (8 to 32 bits, and floats), AAC and Apple Lossless in M4A and CAF, Ogg Vorbis and Opus, at any rate. Of a file with more than two channels the first two are heard. A file that cannot be read is said once, with why.

**Its beat.** The first time it reads a song it finds its tempo, its first downbeat and its strong attacks. This is for songs of one tempo from beginning to end, in bars of four beats: a drummer who drifts, or a song that changes its tempo, goes off the beat. The beat is where the lows, the mids and the highs attack at once, as a kick or a snare does and a hat or a bass between the beats does not. The first beat of a bar is told by where the chords change, where new parts of the song begin and where the lows attack. Drum and bass at 174 is found as 87, and followed at either.

It also says how sure it is, from 0 to 1 (`sure` in the answer to `wave`). Under 0.15 it gives no beat at all, as for music without one. Under about 0.5 listen before you trust it: the beats may be right and the bar wrong. Songs over one unchanging chord, and drums with the first beat left out, are the hardest. Where it hears wrong, set `bpm` and `first` by ear, and those hold.

A song that comes in on the next bar of the patch's transport, with no wire to it (`oj blob add` sets `deck.song`):

```
node clock ctl.transport bpm=126
node deck  audio.player
node go    ctl.pulse rate=0.01
node out   audio.out
wire go.tick    -> deck.press
wire deck.audio -> out.audio
```

`examples/deck.oj` plays a loop made at 124 BPM at 128, with a click over it.

## Inputs

| Input | What it does |
|---|---|
| `song` | the file. Another one while it plays starts at its own cue, by the same rule as any start; the one before plays until then |
| `press` | the one button: it starts what stands still, stops what plays, and takes a start back that still waits |
| `play`, `stop` | start when it does not play; stop, back to the cue |
| `seek` | a trigger whose number is a place in seconds: go there, on the trigger's frame. While it follows the transport it goes to the nearest place on the beat. While it stands still, the next start is from there |
| `start` | when a start is heard while the transport plays: at once, on the next beat, on the next bar, or on the next phrase (8 bars, counted from the transport's first; the bar it jumps to while it plays, as at the start of a loop, begins one too). A press up to a beat after such a line (half a beat for `beat`) is not too late: the song starts at once where it would be by then. While the transport counts in, or waits for the bar of a clock it follows, a start in time with it waits for its first beat. A start that waits when the transport stops is called off |
| `follow` | on: with a transport that plays, the song takes its tempo and its beats lie on the transport's, for as long as both play, through a glide, a jump and a loop of the transport. Where the half or the double of its tempo is nearer, it takes that. Off, or with no transport that plays: its own tempo times `speed` |
| `speed` | the tempo when it does not follow, 1 as it was made. A song whose transport stops goes on at the tempo it had, until `speed` is moved |
| `keylock` | on: another tempo keeps the key. Off: faster is higher, as on a turntable |
| `repeat` | on: at its end it begins again. A loop of a whole number of beats goes round with no seam and stays on the beat |
| `loop` | above 0: so many beats, from the one it is on, go round until it is 0 again; then the song goes on from there |
| `cue` | where it starts and where `stop` puts it, in seconds; -1 is the first downbeat, or the file's start when no beat was found |
| `bpm`, `first` | the song's tempo and its first downbeat in seconds, in place of what was found; 0 and -1 use what was found |
| `level` | how loud, 0 to 4. It moves smoothly. Openjammer sets it once for a song that is let go on the canvas, so that every song plays at -14 LUFS (`src/core/autoGain.ts`) |
| `listen` | hear it in the headphones, or no more: at once and on the transport's beat, from where it stands, through the output `ears`. What `audio` plays, and when, is the same with or without it. A `seek` while the song stands still moves both. Once the song starts for the room, this ends |
| `resume` | a trigger whose number is a place in seconds: play on from there as soon as the song is read that far, on the transport's beats again when it follows. What the reading takes is left out, and after 30 seconds it is given up. The engine asks this after a crash |
| `clock`, `tempo`, `beats`, `bar`, `counting` | the transport, followed by themselves; wire them when the patch has more than one |

## Outputs

`audio` is stereo or mono, as what it leads to takes. `playing` and `waiting` (for its line, or for the song to be read) are switches. `position` and `length` are in seconds, and `rate` is the tempo it plays at now. `beat` fires on each beat of the song and `line` on the first of each bar, on their exact frames. `resume` says where it plays, in seconds, and -1 when it does not: with it the engine has the song play on after a crash ([kinds.md](../../../docs/kinds.md)). `ears` is what is heard since `listen`, for an [`audio.cue`](../audio.cue/README.md), and `listening` says whether it is.

## How it sounds

At its own tempo and the patch's own rate the samples are the file's, bit for bit. A file of another rate is converted with an error under -110 dB. Every start, stop, jump and turn fades over 4 ms.

At another tempo in its own key it is not smeared: what is heard is the song's own samples, and a few milliseconds are left out, or played twice, between its attacks, where the wave is most like itself. Attacks keep to the beat: on three recorded songs, at 4% faster and at 6% slower, half of the strongest came within a millisecond of their time and nine in ten within six. A drum on its own comes within a hundredth of one up to 15% faster or slower. Far beyond that it still plays, and sounds stretched.

A song is decoded and looked at away from the sound. On the computer, and in a page, it can start before it is wholly read, unless it is to follow the transport: then its beat has to be found first, which takes a second or a few. A song is held decoded: five minutes of stereo at 44.1 kHz take about 100 MB, at 96 kHz 230 MB. `oj render` reads each song whole before it is heard, so a render is the same each time.
