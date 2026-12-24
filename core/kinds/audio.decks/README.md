# audio.decks

Goes from what plays into what comes next, in time: up to eight sounds are its rows, one of them is in front, and `go` brings another one in on a line of the patch's transport, with no wire to it.

A change from a beat into a song, eight bars long, on the next phrase after `now` rises: a pad (`oj blob add` sets `song.song`):

```
node clock ctl.transport bpm=126
node beat  audio.saw     freq=55
node song  audio.player  start=3
node decks audio.decks   bars=8
node now   ctl.trigger
node out   audio.out
wire beat.audio  -> decks.in1
wire song.audio  -> decks.in2
wire now.press   -> decks.go2
wire now.press   -> song.play
wire decks.audio -> out.audio
```

**A change.** From its line on, the new row rises without its lows (under 250 Hz) while the old one gives way. On the bar line half way the lows change hands: the old bass ends in the quarter of a beat before that line, the new one is whole on it, and the two are never heard together. Then the old row falls away, and at the end only the new one is heard. The two shares always add up to the same loudness, so nothing gets louder on the way.

**At rest** the row in front is given as it came in, sample for sample. No filter is in its way.

**Changing your mind.** `go` to the row in front turns the change round at once: it goes back as it came, in the time it took. While a change still waits for its line, it takes it back. `go` to a third row lets the change go on until the third row's own line, and turns there from where it is. `go` to the row that comes in does nothing.

**A row held by hand.** `level1` to `level8` are 0: a row is heard only when it is in front. Above 0 it stays at least so loud beside the row in front, without its lows, as a beat kept under a song. In front it is heard whole, whatever its level.

## Inputs

| Input | What it does |
|---|---|
| `in1` to `in8` | the rows, mono or stereo; a mono one is as loud on both sides |
| `go` | a trigger whose number is the row to bring in, 1 to 8 |
| `go1` to `go8` | the same with a trigger for each row, for a pad each |
| `cut` | a trigger whose number is the row to bring in at once and whole, on the next bar, whatever `bars` and `start` say: a loop in place of what it was kept from |
| `bars` | how long a change is, in bars of the transport; 0 cuts on the line |
| `start` | the line a change waits for while the transport plays: none, the next beat, bar, or phrase of 8 bars, counted from the transport's first; the bar it jumps to while it plays, as at the start of a loop, begins one too. Up to a beat after a bar or a phrase (half a beat for `beat`) is not too late, the same as in `audio.player` |
| `first` | the row in front when it begins, 1 unless set; 0 is none |
| `level1` to `level8` | see above |
| `clock`, `tempo`, `beats`, `bar`, `counting` | the transport, followed by themselves; wire them when the patch has more than one |

A change is counted on the transport's beats, through a glide of the tempo too. Where the transport is moved, the change goes on from where it was. With no transport that plays it begins at once and counts at 120 BPM in bars of four. While the transport counts in, or waits for the bar of a clock it follows, the row waits for its line as if it played. A row that waits when the transport stops is called off.

## Outputs

`audio` is stereo when one of its rows is. `front` is the row in front; `coming` the row that comes in now, 0 for none, and `progress` how far it has come, from 0 to 1; `waiting` the row that waits for its line, 0 for none. `front` changes when the change is over, and `arrived` fires on that frame with the row's number.

## What to watch for

- It adds what its rows give. Two loud rows may be over full scale while both are heard.
- It does not stop what is not heard: a player goes on in silence until something stops it. In Openjammer the card does.
- Give a player the same `start` as this node, or its song begins on another line than the change.
