# ctl.transport

A patch's clock of beats: it plays, pauses, stops and seeks, and gives the beats and bars of its meter on their exact frames. The host provides this kind; its code is the `oj-transport` crate, which the `oj` host and the core in a page both run, and its manifest is `oj-transport/kind.oj`.

A beat here is a quarter note, which is what a tempo in BPM counts. A position, a seek, a loop and a tempo map are in beats from the start (beat 0 is the first beat of bar 1). The `beat` trigger fires on each beat of the meter: quarters in 4/4, eighths in 6/8.

**One per patch, followed without wires.** An input of another kind that says `from=ctl.transport.<output>` in its manifest reads that output of the patch's one transport when nothing is wired or set into it: `audio.click` follows `click` this way. With two transports such an input must be wired to one, and `oj check` says so.

A metronome in 3/4 at 96 BPM, which needs no wire into the click:

```
node clock ctl.transport bpm=96 per_bar=3
node click audio.click
node out   audio.out
wire click.audio -> out.audio
```

## Inputs

| Input | What it does |
|---|---|
| `play`, `pause`, `stop` | triggers: play (counting in first when `count_in` says so), stand still where it is, stop and go back to where play started (a second `stop` goes to beat 0) |
| `seek` | a trigger whose number is a position in beats, from 0 to 100,000,000: go there, on the trigger's frame. A seek past that is left out and said once as a `problem`. A tempo glide under way goes on from where it had come to, for the beats it had left |
| `bpm` | the tempo, 10 to 999. A change takes effect on the next block, from where the playhead is: the beat does not jump |
| `ramp` | beats a change of `bpm` glides over; 0 jumps. The glide is straight in beats per frame against beats, as in a tempo map |
| `per_bar`, `unit` | the meter: 3 and 4 for 3/4. A change takes the bar the playhead is in: that bar keeps its number and has the new meter |
| `count_in` | bars to count before playing: the `click` sounds, `counting` is 1 and the playhead waits |
| `loop`, `loop_from`, `loop_to` | with `loop` at 1 and `loop_to` above `loop_from`, the playhead goes back to `loop_from` on the frame it reaches `loop_to`, and a tempo glide goes on across the wrap. A playhead on `loop_to` goes back at once; one already past it plays on, as does a loop whose ends fall on one frame |
| `autoplay` | 1 (the default) plays from the node's first block, so a render plays from frame 0; 0 waits for `play` |
| `map` | a tempo map as text; empty for none. While it is given it sets the tempo, and the meter when it has meter lines (without them `per_bar` and `unit` give the meter); `bpm` and `ramp` are not heard |
| `given` | not heard: the tempo a song gave the patch as it began. While `bpm` is still that, nobody chose it, and the next song that begins the set gives its own; one set by hand stays |

A tempo map has one change a line, or a part between `;`:

```text
tempo <beat> <bpm>                 the tempo holds from this beat
tempo <beat> <bpm> -> <bpm2>       it glides to bpm2 by the next tempo
tempo <beat> <bpm> ->              it glides to the next tempo's bpm
meter <beat> <n>/<d>               a meter from this bar line on
```

The first tempo is at beat 0. A tempo may end in `frame=<n>` to pin the frame its beat falls on, as a timeline that places audio by frames does; otherwise its frame is worked out from the tempo before and rounded to a whole frame, and every beat is found from the tempo it is in, so a long song does not drift. A pin wins: from its frame on, the playhead is at its beat. So a beat that the tempo before a pin would put on or after the pinned frame is given on the pinned frame, before the pinned beat and in order, and a seek to such a beat lands on the pinned frame. A block gives at most 16 beats on one frame, and at most 64 in all, which is what an event output carries in a block. Once one is held back, it and the rest wait for the next block and come on its first frame, as many as it has room for, until every one has been given, so none is lost. Meanwhile `position`, `bar_number`, `beat_number` and `phase` say where the playhead is, which is past the beats held back. A seek, a stop, a play, a wrap of the loop, or a change of tempo, meter or map drops the beats held back, and the beats go on from the playhead. A meter starts on a bar line of the meter before. Beats are from 0 to 100,000,000 and frames, pinned or worked out, at most 2^52. `#` starts a comment that runs to the end of its line, `;` and all. A map that cannot be read is said once (`problem` to a served patch's clients, `note:` from `oj render`) and the inputs make the tempo until it is mended. A playhead keeps its beat when a map is given or changed. A map that cannot put it on that beat, because a pin puts that beat on the frame of a later one, waits: it is said once as a `problem`, the playhead plays on with the time it has, and the map takes over on the first block whose beat it can hold (or at once when another map replaces it). A change of map, tempo or meter gives no beat twice and loses none: the beat that was next comes even when the change puts it behind the playhead, on the frame the change acts, and so does every beat of the new grid after it, and a beat the change brings closer, such as a new meter's bar line, comes on its frame.

## Outputs

| Output | What it gives |
|---|---|
| `beat` | a trigger on each beat of the meter while playing, carrying its number in the bar (1 for the first) |
| `bar` | a trigger on the first beat of each bar while playing, carrying the bar's number (1 for the first) |
| `click` | a trigger on each beat while playing and while counting in, carrying its number in the bar: what a metronome follows. Silent in a render of the song |
| `playing`, `counting` | 1 or 0, on the first frame of the block |
| `position` | where the playhead is, in beats, on the first frame of the block, after a `seek`, `stop` or request that acts on that frame, and after the wrap of a loop whose `loop_to` the playhead is on there: a play at `loop_to` says `loop_from`, where that frame plays. A number of the engine has 24 bits, so past about 16,000 beats it is exact to a thousandth of a beat only; the triggers and `phase` are exact |
| `bpm` | the tempo at the playhead, on the first frame of the block |
| `bar_number`, `beat_number` | where the playhead is in the meter, on the first frame of the block |
| `bar_start` | where the bar it is in starts, in beats |
| `per_bar`, `unit` | the meter of that bar: 3 and 4 for 3/4, also where a `map` changes it |
| `phase` | a stream: how far through the beat of the meter each frame is, from 0 to below 1 |

Like every value, these hold for a whole block: each block says the state on its first frame. What changes between those frames shows only as it stands on the next block's first frame, so a change undone within one block (a `pause` and then a `play`) may not show at all. The triggers and `phase` say what falls on each frame.

## Played from clients

`oj serve` takes `transport` requests (see the service table in `core/README.md`):

```bash
oj tell song.oj transport                 # transport <node> playing position=... frame=...
oj tell song.oj transport stop
oj tell song.oj transport seek 16
oj tell song.oj transport tempo 128 4     # glide to 128 BPM over four beats
oj tell song.oj transport meter 7/8
oj tell song.oj transport loop 0 16
```

Play, pause, stop and seek are not edits: nothing is written. They act at the next block; a transport keeps 64 of them for it, and refuses one more until that block has run. A transport named like a request is named before one: `transport play stop`. Tempo, meter, loop and count-in are ops on the inputs above, kept in the patch and told as `op` lines. A `transport` line says where the transport is at its `frame=`, the first frame of the block after the one that ran last, before what is asked for that block: the outputs of that next block say the same unless something acts on its first frame. Every client hears a `transport` line when the transport's motion, place, loop or map changes, and when its tempo or meter changes (at most 30 times a second).
