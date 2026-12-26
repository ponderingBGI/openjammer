# The timeline — OpenJammer's DAW

The timeline docked below the canvas is a complete arrangement surface: tracks and clips,
MIDI editing, levels and automation, recording, and finished-file export. It follows the
same architectural rule as the canvas: the human interface and the agent edit one shared
document with one reversible vocabulary. There is no agent-only song model and no second
audio engine.

For the architectural boundary, see [BOUNDARY.md §9](BOUNDARY.md#9-one-core-two-clocks--offline-render-is-not-a-third-executor).
For the agent's callable contract, see [agent-tools.md](agent-tools.md).

## The song and the engine

The timeline and the inside of a clip edit the song the engine keeps beside the
served patch (`<patch>.song`, see "The timeline" in `core/README.md`), and the patch's
transport plays it. Recording MIDI and audio, loop takes, punch in and out, the click and
count-in work on the core (see "Recording" below), and recorded audio clips play and are
drawn with their waveform. A clip of sound has its gain and fades on the core (see "Clip
gain and fades" below), a sound file dropped on a track goes into the song, and each
lane's head is its strip of the mixer (see "How loud, and where" below), and so do exporting the song as
sound and automation lanes (see "Automation (on the core)" below).

"On the core" below means in the engine that plays, on the desktop and in a page alike. There is
no other.

### How loud, and where

There is no mixer panel. The head of a lane is its strip: it is filled with the track's colour as far
as the track is loud, and what sounds runs along its foot. **Pull the head sideways** and it is louder
or quieter; pull it up or down and the track takes another place. One pull is one of the two, decided
by where it goes first (`TrackHeader.tsx`, `laneLevel.ts`).

- The pull starts from the level there is, never from where the hand landed, and holds at 0 dB for
  3 px. Shift makes it ten times finer. The name gives way to the number while it moves.
- The scale is the cube root of the gain, from silence to +12 dB, so equal ways sound like equal steps
  and 0 dB is at 63% of the width.
- Several chosen lanes go together and keep their distance. Each pull is one step of undo.
- The handle at the end of the fill shows under the hand; a double click on it brings back 0 dB. For
  the keyboard and a screen reader it is a slider named after the track.
- Pan is the small dial at the right. Mute, solo and pan show with the hand, and stay while they are
  not at rest.
- The right button brings the ring of tools ([The right button](#the-right-button)).


A track's gain and pan are the song's: its `track` node holds `gain` (linear, 0 to 4, so
-inf to +12 dB) and `pan` (-1 to 1), beside the `mute` and `solo` it already had, and a
`timeline.track` node gives them out as values (`gain`, `pan`, and `muted`, which is 1 when the
track is muted or another track is soloed and it is not). On the canvas a track's strip is its
sound through an `audio.pan` into an `audio.out`, with those three wired into the pan's `pan`
and the output's `volume` and `mute`, so the strip can be seen and changed like any other
node. An output that other sounds reach too (two tracks into an `audio.mix`) is a bus: there
the strip is an `audio.pan` and an `audio.gain` on the track's own sound before it joins the
others, driven by the track node's `pan` and `level` (its gain, or 0 while it is not heard)
and gliding at the fader's pace (`glide=0.01`), and the bus is left as it is. A track made here gets its strip with it; a track made before the mixer was on the core
gets it on the first change of its mix, and the volume its output was set to becomes the
track's gain. The output's fader and the pan glide over 10 ms, so a change while the song
plays does not click. Solo is solo in place, as before: several tracks may be soloed, and a
muted track stays muted though soloed. Each pull, pan drag, mute or solo is one step of
undo; a pull is heard while it moves. What runs along a head's foot is the peak of the track's own sound, on the
same dB scale as a speaker's meter, red at full scale. `oj render` plays the same patch and song, so it hears the mix.

### Clip gain and fades (on the core)

**Every clip has a line across it: how loud it is.** Drag the line up or down, from silence to
+12 dB, with Shift for fine steps; it is heard while it moves, and the clip looks as loud as it is.
It stands by the law of a lane's level (`laneLevel.ts`), so 0 dB is a little above the middle, and
holds the hand there. A double-click brings it back to 0 dB, and on a clip that is at 0 dB goes
inside as anywhere on it. Pulled sideways the line lets go and the clip moves. With several clips
chosen, all of them go along and keep their distance. The line is always there, faint; under the
hand it is clear and says the level. For the keyboard it is a slider (arrows, Home). It is not drawn
on a clip too small for it (`ClipView.tsx`, `useClipGesture.ts`).

A clip of sound plays its gain on its own frames. **A clip of notes** is as loud as its line says
whatever instrument plays it, since the line turns the track's whole sound and not how hard the notes
are played: the track goes to a clip's gain with the clip's first note, a tail keeps the gain it began
with until then, and what is played by hand while the song stands is not turned
(`core/docs/timeline.md`, "Gain and fades").

A clip of sound shows, under the hand or when it alone is chosen, a square grip at each top corner of
its sound. Drag it along the clip to fade in or out; double-click it (or press Enter on it) for the
next curve: Linear, Constant power, Fast, Slow and S-curve, the same curves the engine plays. While a
drag runs, a pill in the clip's top right corner says the value. Each drag is one step of undo; the
grips are sliders for the keyboard too. The part a fade takes away is veiled, so the clip looks as it
sounds. A locked clip shows its line and fades and keeps them. A clip of notes keeps its fades (a split
gives both halves a one-millisecond fade, as before) and plays its notes without them.

**The line bends** (`src/song/envelope.ts`, `levelPoint.ts`). Alt+click puts a point on the line of a clip's
gain, where it is and on the grid; the clip sounds as before until the point is pulled. Up and down it
stays on its beat, sideways it keeps its level, and it never passes the next. A double-click or Delete
takes it off. The rest of the line is still pulled as a whole, and the points keep their shape. The line
is straight as it is drawn and as it is heard, for a held chord as for a sound, and the wave is drawn as
loud as it plays. Pulling the line of a marked part does not cut the clip: the line steps down where the
part begins and back up where it ends, over a hundredth of a second before each edge, so a beat on it
is as loud as it should be from its start. A trim, a split or a move takes the line along with the music.

**Two words for a chosen clip** (`src/core/workOnSounds.ts`, `src/song/turnedRound.ts`). "Normalize" sets the
gain so that the loudest place that is heard, along the line drawn on the clip, is a decibel below full
level. A sound too quiet for the 12 dB a line can add is made as a louder one instead. "Reverse" plays a
clip backwards, with its fades, its line and its round: the turned sound is a sound of its own in the
song, with up to ten seconds on either side of what the clip plays, so its edges still pull out. Said
again, it plays forwards. Of notes it turns round the chosen ones in the time they take, or all that the
chosen clip plays. Each is one step of undo, and other clips of the same sound stay as they are.

**Sound files into the song.** Hold rows of the library, or sound files from the computer, over
the timeline: the lanes part and a ghost lies where each will be. Over a track of sound they go
on it, on the grid, one after the other. Anywhere else each gets a track of its own, called what
the sound is, all from the same place, so a set of stems lies as it was mixed. Each clip is as
long as the sound at the tempo there, and a drop is one step of undo. On an empty timeline it
begins the song, and a file that is no sound goes to the canvas as its card.

**A loop goes with the song** (`src/song/loopTempo.ts`). A sound of up to a minute that is whole bars
long, at the tempo in its name or the one the engine hears in it, lands on its bars and follows the
song's tempo in its own key; in a song with nothing in it yet, the song takes the loop's tempo. The ring
on a clip gives any sound its own speed back, or lets it follow, from the tempo the song has now.

**A take goes with the song too**, when it was played to something: the click, a sequencer on the
canvas, or a clip on another track that goes with the tempo itself (`playedTo` in the same file). It
remembers the tempo it was played to, also when it is kept only later, sounds exactly as it was played at
it, and keeps its place on the beat when the song gets another. What was played with nothing to keep
time, or while the tempo moved, keeps its own speed. So do free takes played one over the other: they
stay together, and the song can be given their tempo afterwards.

**A MIDI file into the song** (`src/song/midiFile.ts`, `src/song/dropNotes.ts`). It is held and let
go like a sound, on a bar line unless another grid was chosen; a file of several parts let go on
an empty timeline is the song, and begins at its first bar. A song that comes in or is opened is
seen from its first bar to its last. Each part becomes a track of its own, called as the file calls
it, with an instrument of that name made for it on the canvas: the recorded instrument nearest to the one the file asks
for (`src/core/recorded.ts`), by the octaves that bring its notes where that has a sound, a synth
for a lead or a pad, and the drum kit for its drums. A file of one part let go on a track that plays an instrument is played by
that instrument. The file's tempo, and its meter, with every change of them, are taken by a song that has no clips yet; any other
song keeps its own. All of it is one step of undo, and the instruments made for it go and come
back with their tracks, unless a keyboard plays them by then (`instrumentLines`, `takenOutLines`
in `src/core/coreSong.ts`). Each part is as loud beside the others, and as far to a side, as the file
has it when the part begins (volume, expression and pan), and all of them are turned down together by
the root of how many they are, so a song of ten parts is about as loud as one instrument. Its bends
and its modulation wheel stay with the notes.

**A project of another program into the song** (`src/song/dropProject.ts`,
`src/song/files/readDawproject.ts`). A DAWproject, the open format Bitwig Studio, Studio One and Cubase
save, is let go like a MIDI file: on the canvas or on the timeline. So is a set of Ableton Live, with the
folder of its project or a zip of that, because its sounds lie beside it. Its tracks come in the groups they
are in, with their names, colours, levels and pan, the lines that move those, their clips with loops,
fades and levels, their notes, their sounds and the marks. A track of notes is played by the instrument
its name says (`playsOld` in `src/core/recorded.ts`), and by a piano when it says none. In a song with no
clip yet it begins at the first bar, at its own tempo and meter, with every change of them; in any
other it goes where it was let go, the notes on that song's beat and the sounds at their own speed. A
sound that was stretched to the tempo there follows it here too, and the line of a clip's gain comes
along. All of it is one step of undo.
What stays behind is listed beside the song, each missing sound by its name and with why: a sound that was stretched more in one place than in
another is stretched evenly, one that is played at two paces keeps the one most of it has,
and a sound that is not in the file is missing. Plugins,
sends, the clip launcher and tracks with nothing on them are left out; an empty track that somebody
named is listed too. Pro Tools does not write a
format others read: bring its songs as one sound file per track and a MIDI file.

A set of Live (`src/song/files/readLiveSet.ts`) is said again as a DAWproject and read as one, so both
end up the same. A clip that is tuned there becomes a sound of its own, at that pitch. When nothing is
on the arrangement, the scenes of the Session View come one after another, each with a mark. In a
folder with several sets the newest at the top opens; Live's own `Backup` folder is not looked in
(`src/song/files/liveFolders.ts`). The files are read when they are wanted, one at a time
(`src/utils/fileSet.ts`), so a zip of a gigabyte opens too.

**A track of sound has a card** on the canvas (`src/components/Nodes/TrackFace.tsx`): its clips as
one wave on the track's colour, with the playhead; a press or a drag on the wave moves the song
there. It stands under the instrument, cabled through the track's mix into the speaker that is
there, or into a new one, and its cable goes into an effect like any other. The track and its card
are one thing: remove or duplicate either and the other follows, and undo brings a card back with
its cables (`takeOutTracks`, `wasThere` in `src/core/coreSong.ts`). A track that plays an
instrument has its lane for a face and no card; one with only sounds gets a voice with its first
notes. A file is kept beside
the patch as the library keeps one, made a WAV first when it is not one the engine reads; the
engine reads its length and waveform from the bytes (`song sound <hash>`), and the same bytes
are one source, whether recorded or dropped. Any other track added on the core
gets a `timeline.track` node, an `audio.poly` voice and an `audio.out` in the patch; its
instrument is changed on the canvas. Tempo and meter are the transport's. Song nodes the
arrangement cannot show (a clip whose track or source is missing, a note whose source is
missing, a location type it has no mark for, a kind it does not know) are left as they are:
an edit here changes and deletes only what the arrangement wrote or shows.

**A clip whose file is not in the project** is silent, and says so where it lies: dashed, with its
name, and one press on it goes to find the file (`ClipView.tsx`, from the engine's `missing`).

### Automation (on the core)

**A dial turned while the song plays can stay in the song** (`src/song/turns.ts`). Nothing is armed
and there is no mode. While the timeline is open and the song plays, what a hand does to a dial on a
card hangs under the card as a small curve (`MoveTag.tsx`). A press on it puts it in the song: the
curve flies to its place under the track, one step of undo. Left alone it goes away, and the dial
stays as it was left. In a loop each round goes over the one before.

**A dial the song moves turns by itself**, on its card and on the head of a lane. A hand on it is
written over its line for as long as it holds on, then the line has it again. While the song stands
still the hand moves the whole line up or down. **A choice among words** (the look of a `light.show`,
the kit of a drum machine) is made with one press, on the beat it came a little late for, and stays
until the line chooses again, also while the song stands still. With the wheel or the keys the hand is there until a
moment after the last turn. Only a hand writes: what the assistant sets, an undo or a cable from
another node does not.

**What turns a dial by a cable goes into the song too**: the fader between two moods (`ctl.morph`), the
rate of a slow wave. Slid while the song plays, the fader leaves one line, "Fader", and every dial it
turns follows it. The line is on the first track whose sound a dial of it shapes.

**A knob of a device does the same**, though it turns the dial through a cable. Its movement hangs under
the card it turns, and knobs turned together are one movement. Once the dial has a line, the knob has
the dial from its first move until 0.6 s after its last, and the line goes on from there within 0.2 s
(`part_hands` in `core/oj-timeline/src/host.rs`). While the song stands still, or with the timeline
closed, a knob only plays: it moves no line. A knob that stands elsewhere than its dial takes the dial
along from where it is, also from where the line has it, so nothing jumps
([devices.md](devices.md)).

**Automation** in the ring of a lane's head opens the line of its level. A line moves the track's gain
(in dB, as the head says it) or pan, or a number value input of a node on the canvas: the name of the
dial is a menu of the inputs of the nodes the track's sound reaches (its instrument and what follows
it), that nothing but a device's control is wired to; of a recorded instrument or a group, which are made
of a patch, the dials its card shows; then the inputs of what turns those by a cable, where they say
from where to where they go (`turning` in `src/core/coreAutomation.ts`). A line of a group moves every input inside that the dial leads to,
however deep. Each dial has a line of its own, and one of a track's lines is shown at a time.

Pull across the paper and the line goes where the hand went; before and after, it is as it was. Up the
paper is up the dial, and a frequency goes by its ratios there as it does on its dial, so a line
between two points is drawn where it is heard and not always straight. Its points come up when the
hand is there: double-click for another one, drag one to move it, `Delete` takes it out, Shift-drag
chooses a range to pull up or down. All of it is heard while it moves, `Escape` gives it back, and each
gesture is one step of undo. The ring on a line makes it go in steps or glide, silences it, takes it
out of the song or puts it away.

Each lane is an `automation` node of the song (`core/docs/timeline.md`, "Automation"), and the
engine plays it: on the first frame of each block of 64 frames it sets the input to the
lane's value at the beat the transport's playhead is on there, through the tempo map, so a
lane follows a seek, a loop and a change of tempo, and is heard while the transport is
stopped too (the value at the playhead). `oj render` plays it the same way.

Who wins: a lane that plays wins over the value set by hand on the canvas (as a DAW's Read
mode); a lane set Off, or taken away, gives the input back the value it holds on the patch.
A wire wins over a lane: a lane of a wired input is not heard, the lane's header says "Wired"
on a tinted pill where its value would be (why is its hover hint; "Gone" says so
of a node no longer there, "Unusable" of what is no number input),
and `oj check` notes it. An Off lane
is drawn with a dashed line. Two lanes of one input: the first by id plays.
A lane of a track's gain or pan moves the track node's `gain`, `level` and `pan`, so the
track's strip follows it wherever the strip is (an output of its own, or a pan and gain before
a shared bus), at the strip's own pace; the strip's inputs are wired from the track node, so
the parameter menu does not offer them and a lane of one is not heard. A track made before the
strip was on the core gets its strip when a lane of its gain or pan is drawn, as it does when
its level is first moved.

The old app's states are kept in the song: Write as Off, Touch and Latch as Play. Not on the
core: curves other than steps and straight lines, a value finer than a block (64 frames, 1.3 ms at 48 kHz), and
the inputs of a group or inside one.

**"Fade the song out"**, typed or said, draws such a line on the level of each track that something
lies on (`src/song/fadeOut.ts`): over the last four bars, or over half of a short song, from the level it
has there down to nothing. A track in a group goes with its group. The lines are shown, so the fade is
made longer or shorter by their points. Past the end of the song its instruments are silent then, as the
line says.

### An old project's song (on the core)

"Bring in an old project" in the field brings an old project's song into the song beside the patch
(`src/core/importOldSong.ts`), in the same step of undo as its nodes. Each track becomes a
`timeline.track` node with its name, colour, order, mute, solo, gain and pan; its instrument
takes the track's notes, and its sound goes through a strip of its own (`audio.pan` into
`audio.out`), where the old app put the track's gain and pan stage. MIDI clips and their
notes, sound clips with their gain and fades, marks, the loop, punch and song range, and
lanes of the track's gain or pan or of an input the core node has in the same units all
come over. The old song held one tempo and one meter: they go on the patch's transport, or
on one the import makes. A recorded take lived in the old app's engine, not in the file: its
bytes come from the library row of the same asset number, if this computer has one. What
cannot come (a take with no copy, a lane of a setting with no input, a microphone a track
played through, a mix two tracks share before the output) is listed in the import report
with why. The old Song node is the timeline itself, so it is not made as a node.

## Opening and closing the timeline

The timeline is docked below the canvas and is there from the start. **Tab** opens and closes
it, or drag its edge ([shell.md](shell.md)). Before there is a song it is already the timeline
it will be: the ruler, sixteen bars of grid, the playhead on bar 1, and a lane under the name of
the instrument the keys play. Press in the lane for a clip a bar long, drag for a longer one, or
just play; a double-click makes the clip and goes into it. **Every instrument has a lane**
(`instruments` in `beginSong.ts`): one that no track plays yet has a low one, so a beat for a kit or
a bass can be written without a keyboard or a cable, and its track begins with the first clip. What
a sequencer or an arpeggiator plays has none. Nothing jumps when the first clip lands (`src/song/emptySong.ts`, `beginSong.ts`).

On the canvas `E` goes into the one chosen node that can be entered (a Song opens the timeline)
and `Q` comes out. A card with nothing inside spreads out over the canvas instead, with all its
dials, until `Q` (`cardRoom.ts`).

## What you play is kept

`src/song/ink.ts`, `src/song/playInk.ts`, `src/song/hands.ts`, `src/song/inTime.ts`, `src/song/inkLeft.ts`, `src/song/soundLeft.ts`, `src/core/coreInk.ts`,
`src/components/Arrangement/InkView.tsx`.

There is no need to press Record. Whatever is played on a keyboard of the patch, or sung into a
microphone, appears in its instrument's lane while it is played, as ink that is still wet: it is on
the timeline, not in the song. **What is drawn is heard**: the song never plays past it.

- **Playing is recording** (`hands.ts`), so there is one button. While something is played the play button is on,
  with the song standing still too; the playhead and the place beside it go along with the hands then, and are
  back where the song stands once they rest. Stop ends it at once, `Space` and a pad on Stop too, and the next Play
  has what was played. Record is there only for a track somebody armed; a pad or a word for it ends what is played
  as well, and keeps it.
- **A microphone moves nothing.** A room is never silent. What it hears while the song stands is put aside: it is in no
  lane, and Play leaves it out. "Get back what I just sang" in the search window puts the last of it at the playhead.
  While the song plays, a voice is one take from its first sound to Stop, whatever pauses are in it.
- **A note is where it was played**, not where this page came to read it. The engine says when each was
  (`heard=`, `src/core/noteClock.ts`), so a page that is busy drawing moves nothing that a hand played evenly.
- **The first thing played sets the tempo** (`tempoSet.ts`), in a song with nothing in it whose tempo nobody
  set: once the hands rest, or with Play or `Enter`, if a beat is heard in four strokes or more. The notes stay
  as fast as they were played. A tempo that was said, tapped, or found is the song's: nothing played changes it.
- **`Escape` drops what was just played**, up to 20 seconds later: what is drawn, or what a loop or Play took
  into the song by itself, all that was played in one go. It is asked before everything else `Escape` does,
  unless something is held or a dialog is open. What a hand kept stays. It is one step of undo, also where
  nothing was in the song yet, and a notice offers it back. A pad does it with `drop=`, and so do words: "scrap that".
- **Nothing that was played is lost** (`played.ts`). Every take is written down as soon as it is over, whatever
  becomes of it: dropped, wiped, played over, or put aside because a microphone heard it while the song stood.
  They are a line of small pictures under the steps in History (`PlayedLine.tsx`), "Everything you played" in the
  search window, dashed where they are not in the song. A press has one back in its track, wet, at the playhead
  or behind what is there; Play plays it and `Escape` puts it away again. They are in the browser's database, by
  project, and there after a new start: the notes for good, and three quarters of an hour of the sounds that are
  not in the song.
- **Tempo follows your playing** (`tempoFollow.ts`), in the settings and the search window, is off at first. On,
  what is played while the song stands has a tempo of its own, slower and faster where the hands were. The beat is
  found through all its strokes, a stroke that is a little off does not bend it, and it stands on the beats of
  that and sounds as it was played. The song has those tempos from there on once the take is in it, in the same
  step of undo, so what is added next is on the same beat. Where something else in the song goes on beside it, or
  other programs lead the tempo, there is a beat already, and it stays.
- **Snap to the beat** (`inTime.ts`), in the settings and the search window, is off at first. On, a note goes
  onto the nearest sixteenth as it is kept, or onto triplets where the phrase is in those; one clearly between
  two places stays as it was played.
- **Play takes it along.** Every phrase the lanes show, and the song comes to, goes into it first,
  each as one step of undo. A phrase that had no room at the playhead lies further on: Play begins
  there, and Stop goes back to where the playhead was put. A key struck right after Play, before the
  engine has begun, is the first beat, as long as it was held.
- **In a loop, each round is heard in the next.** What was played goes into the song just before the
  loop comes round. A key still held ends with the round. One struck a moment before the end is the
  first beat of the next round, played early, and stands on it.
- **L closes the loop around what was just played**, as a looper's pedal does (`src/song/loopInk.ts`);
  so does the loop beside Play, which is there as soon as something was played. While the song plays
  the loop is the bars that were played. Pressed late, the song goes back by whole rounds, so the beat
  goes on; within 150 ms what began in the round meanwhile is heard at once. A stroke that is only the
  first beat of the next round is not doubled.
- **Over a loop that runs, L is another layer** while the timeline is away: the last round of what was
  played goes into the loop, which goes on, as one step of undo. With nothing new played it turns the
  loop off. With the timeline open each round goes in by itself (below).
- **The first beat there is sets the tempo.** In a song with nothing in it and no tempo set, played while it stands,
  the time from the first stroke to L is one, two, four or more bars, whichever is nearest to the
  tempo that was set, or to 105. The song goes on from where the hand is, however long the engine
  took. More than two seconds after the last stroke L is no beat: the loop is laid down in whole bars
  of the song's tempo, and nothing starts by itself. All of it is one step of undo.
- **What the keys play at once is kept at once.** Each instrument under the keys gets what it was heard
  playing: both of a layer the same notes, each hand of a split keyboard its own (`playedFrom` in
  `src/song/beginSong.ts`). They go to one place, also where only one of their lanes is full there, and
  `Enter` keeps them all as one step of undo.
- **What a looper records is the looper's.** Played while a looper behind the instrument records, it
  is drawn paler, and Play and a loop's next round leave it out: it is heard from the looper, and
  would be heard twice. A press or `Enter` still makes it a clip.
- **What is done to the whole song is done to it too.** "Quantize", "swing", "octave up", "turn up bass",
  "from the top" and Export take what the lanes show, as Play does. With clips or notes chosen only those are meant.
- **It is still there when the project is opened again.** What each lane shows comes back as ink
  after a reload, another project, or the app closed: kept in this browser, not in the project. A
  phrase that is still being sung then is not.
- **Only while the timeline is open.** What nobody sees is not put into the song, so on a stage,
  with the canvas alone, a loop stays as it is under any solo.
- **A song comes along.** A song that a Player played while something was played to it goes into the
  song with that, on a track of its own, from the beat it came in on (`src/core/songsAlong.ts`): the
  next Play has both, from the timeline, and so has the export. Stopped with its own button it ends
  there; stopped with the transport it lies there to its end. The clip follows the song's tempo,
  whatever it was then. Through a Decks a song lies there while its row was heard, with a fade where
  the row came or went (the change of the lows is not in it), and a loop is one clip that goes round. It is a step of undo of its own.
- **A drum that is hit on its card is ink too**, in the lane of the keyboard that plays the kit,
  or in the kit's own.
- **Press it, or press `Enter`, and it is a clip.** One step of undo.
  The clip is chosen, so "duplicate", "quantize" and the keys for clips are about it, and `Enter`
  again goes inside, unless something was played since. Undone, it is out of sight and is not taken
  along again; the arrows on the ink still find it.
- **Inside an open clip** a note played looks like the clip's own from the moment its key goes up.
- **Where it stands.** With the transport held, at the playhead, its first note first, or behind
  what is there already. While the song rolls, where it was heard. The view goes there with it,
  and again when it is kept, unless it is in sight or the view follows the music.
- **Played over a clip, it joins that clip**, so all that was heard together stays. Between
  clips it gets one of its own. A clip that is muted, locked or sound is left
  as it is and heard with the new one; a copy that shares its notes with others gets its own.
- **Bends and vibrato stay with the notes** (`src/song/strips.ts`). Where the pitch strip and the
  mod strip went is kept in the notes' source, so it goes wherever the clip goes. Over a clip only
  what the hand moved is written over what was there. In the clip a bent note is drawn where it goes,
  and one with vibrato quivers (`clipPaint.ts`). "Reverse" turns them round with the notes, unless
  a note that stays is heard there too, and a loop that is written out has them in every round.
- **Struck a hair early, it is not lost.** A note that comes up to 60 ms before a clip, the next round
  of a loop or the first bar of a new clip begins, and is held over that line, is the first note
  there.
- **Three seconds without a key** begin another phrase. The arrows on the ink look at the ones
  before; the cross wipes one away.
- An instrument that has no track gets a lane of its own once it is played.
- The ink is the session's. It is not saved with the project.

**What is sung** (`src/song/soundInk.ts`, `src/core/coreSoundInk.ts`, `InkWave.tsx`) is a wave in
the lane of the microphone, an `audio.in`.

- A microphone that only feeds what measures it (a tuner, a level) is not taken down.
- Two microphones that hear the same `channel` hear one voice: it goes to the one chosen last, by its
  card or its lane, so a second voice gets a lane of its own and the first is not doubled.
- The page asks the engine for every sample the microphone hears (`tap`), and learns how loud the
  room is. What stands out from it is a phrase, from just before its first sound to Stop, and at most a second and a
  half longer where it rings on. While the song stands it is over after three seconds of quiet, which are cut off again.
- It stands on the beat it was sung on: how far the engine is ahead of the ear, and how long the
  microphone takes, are taken off. What plugins add is not. Each pass of a loop is a phrase of its
  own, and nothing is lost between two of them.
- Kept, it is a clip with the very samples that came in, as a sound of the project. The clip begins
  at the first sound; what came just before it is there to be trimmed open.
- Sounds of a lane that are heard at once share its height (`sharesOf` in `geometry.ts`): a second
  voice stands under the first while it is sung. Sounds that only meet at their ends, and a take
  over the one it replaces, lie over each other.
- The microphone then sounds through its track (`sound` of the `timeline.track`), so the voice now
  and the voice in the song go through one mix and the same effects. A microphone that was wired to
  nothing heard is not heard live either, since in a room with its speakers it would howl.
  **Hear yourself** on its opened card turns that on.
- **A microphone that hears the loudspeakers does not put the song into the song.** What it hears is
  drawn, but Play and a loop's next round leave out a phrase that is only the song again
  (`src/song/songAgain.ts`). It finds how the room changes the song and how late it comes back, from
  the sound alone, and looks at what is left over: a voice, also one that sings the same line as an
  instrument. Where that can't be told, as when the sound broke off on a busy computer, the phrase is
  kept. A press, `Enter` and Record keep anything.
  What is sung over the loudspeakers has the song in it; headphones keep it to the voice.

**Record** is for a take with a count-in, a punch, loop passes, or sound from a microphone (see
"Recording"). Its button stands in the transport once a track is armed. With none armed by hand, a take goes where the
hands are (`src/song/recordNow.ts`): into the track the keyboard plays now, or a new one for an instrument that has none,
never over the part of another. "Record piano" records that instrument, with the keyboard on it.

## The whole song at its foot

While some of the song is out of sight, all of it lies along the bottom of the timeline, where a
scrollbar would be (`SongStrip.tsx`): a thin line of clips in the colours of their tracks, taller
under the hand, with the playhead in it and a frame round what the timeline shows. The frame is
pulled along, its ends are pulled for more or less of the song, a press beside it goes there and
`Escape` goes back. A song that is all in sight has none.

## The colours of the tracks

A track wears its own colour, or one by its instrument, so that it is the same each time the song is
opened. One that comes into a song where another wears it already is given the colour worn least, and
keeps it in the song (`trackTint.ts`). There are eight; red and grey are not among them, for they say
that something records or is silent.

## A part of the song in the hand

A stretch of time is marked by a drag over empty lanes, and over clips by a drag in their upper part:
above the line of a clip at 0 dB the hand marks, below it the hand takes the clip. A hairline shows
where the stretch would begin (`.arrangement-clip__time`). A press there without a drag chooses the
clip, two go inside it. A named clip is still moved by its name.

What is marked is a thing of its own (`MarkedPart.tsx`, `holdMarked.ts`). Its ends are pulled, and
taken lower down it comes along: over what lies there, to other tracks too, with `Alt` a copy of it.
A press on it chooses the clip under it. `Ctrl+A` marks the same time in all tracks, and pressed
again chooses every clip. The right button brings the ring (`stretchTools.tsx`), and the song itself
shows what each tool would make of it.

- **Once more** (`Ctrl+D`) puts it right behind itself, and marks that, for a third. Marked through
  all that sounds it is a part of the song, and the song opens up for it: marks and what comes behind
  go along. Marked in some tracks it takes the place of what they play there, so that they stay in
  time with the others.
- **Its level is its own.** The line of a clip's level is drawn anew in what is marked
  (`MarkedPart.tsx`): pulled up or down, only that part gets louder or quieter, all that is marked by
  as much. Two presses on it bring it back to 0 dB.
- **The arrows move it** by the grid (`Shift` finer, `Alt` by a bar) and from track to track. What it
  only passes over is there again when it has passed, as under a hand (`nudgeChosen`,
  `moveChosenDown`). Clips that are chosen go from track to track together, or not at all.
- **It keeps its silence and its place.** What is copied begins where the stretch does, not at its
  first clip, and an empty track between two others stays between them.
- **The lines of its dials come along**, and beside the stretch each line goes as it did
  (`src/song/lines.ts`).

What is done to it is worked out in `src/song/stretch.ts`, from the same verbs as everything else.

## Room in the song

Hold a hand still on the ruler for a third of a second and the song is cut there, through every
track (`Seam.tsx`). Pull to the right and it opens; pull to the left and what lies in front of the
cut folds away under what comes behind it. It goes by the grid, `Ctrl` lets it go free, `Escape`
puts it back. Let go without a pull, it was a press on the ruler.

`Ctrl+E` makes room as long as what is chosen, in front of it; with nothing chosen it is a bar at
the playhead. `Ctrl+Shift+Backspace` takes out what is chosen, a stretch of time or as far as the
chosen clips go. Neither asks anything.

All of it is one verb each way, `insertTime` and `removeTime` (`src/song/shiftTime.ts`), which the
assistant uses too:

- A clip that is cut goes on behind the room where it was.
- The line of a dial or a level holds its value across the room. Over a fold it steps from the
  value of the one side to that of the other.
- Marks, sections and the loop go along when all that sounds in the song does; locked ones stay.
  The loop grows with room inside it. A mark in what is taken out goes with it, and a section that
  began there begins at the fold.
- What plays goes on in its place of the music (`goneTo`, the transport's `along`), and so does a
  playhead that stands. Undo leaves the song exactly as it was.

## The parts of a song

Choose a stretch of time and press `Ctrl+M`: it is a section, and its name is there to be written
over. A section goes on to its own end, to the next one, or to the end of the song
(`src/song/sections.ts`). Its name in the row above the bars (`SectionsRow.tsx`) is a hand on all
that sounds in it:

- A press chooses its stretch in every track, so `L` loops it, `Ctrl+E` makes room as long as it is
  in front of it and `Ctrl+Shift+Backspace` takes it out of the song. `Delete` takes only the name.
  `Shift` chooses as far as another section, `Ctrl` one more.
- Pull it, and it goes between two others or to either end of the song, with the clips, the lines
  and the marks in it. The rest closes up, and all of it is seen while the hand still holds on. Where
  the song has no sections it goes to any bar. `Escape` puts it back.
- Pull it with `Ctrl` and it leaves a copy; `Ctrl+D` puts one right behind it. The copy has the
  same notes, as the copy of a clip does.

One verb does it, `moveTime` (`src/song/moveTime.ts`). It takes the song as pieces of time in a new
order: a clip is cut where a piece ends, a line has in each piece the values it had there and steps
from one to the next. A section that ended where the next began is as long as it was, whatever
stands behind it now. A loop that lay on the section goes along, one round several of them stays.
What plays goes on in the music it was in. The assistant has `moveTime` and `addSection`.

## A song that changes its tempo

The song keeps a list of tempos (`tempos` in `src/song/types.ts`), each held up to the next or, with
`glide`, on its way there. A song of one tempo has no list, and is what it was before there was one.
`src/song/tempoMap.ts` is the one place that turns beats into time by it, as the engine does. In the
patch the list is the `map` of the song's transport, so it is saved, undone and shared like the tempo
(`src/core/coreSong.ts`); a map somebody wrote by hand that says more than a song keeps is left alone.

**One says it**: "slow down at the end" (the last two bars, to seven tenths), "90 bpm from here",
"tempo 100 from bar 5", "one tempo all through" (`src/song/tempoChanges.ts`). The pill shows the tempo
at the playhead, and one set there makes the whole song as much faster or slower. Room made in the
song, or taken out, takes the tempos along.

**One sees it** as a thin line behind the bar numbers (`TempoLine.tsx`), high where the song is fast. Its
points come up with the hand on the ruler and are pulled up, down and along. One pulled level with
those beside it is gone, and with the last of them so is the line. Where a tempo played by hand has
hundreds of them, those there is room for show.

The song's sounds keep their speed; its notes, automation and loop follow the beat. While other
programs or a machine lead, theirs is the tempo, and the song's comes back after them.

## A song that changes its meter

The song keeps its meters like its tempos (`meters` in `src/song/types.ts`): each begins on a bar line of
the one before and holds up to the next, and a song of one meter has no list. They go into the same `map`
of the transport, so the engine's click, its count-in and its bars are those of the ruler.

**One says it**: "7/8 from here", "in 3 from bar 9", "4/4 all through" (`src/song/meterChanges.ts`). What is
in the song stays where it is. "One bar of 2/4" is for a bar that is shorter or longer than the others:
what is behind it comes up or makes room, and goes on in the meter it had. With several meters, one from
the list ("3/4") is meant for where the playhead stands. The ruler shows a meter beside the number of the
bar it begins. A part that is carried elsewhere takes its meters along.

**`src/song/time.ts` is the one place that knows where bars lie.** Ask it for a bar (`barStart`, `barEnd`,
`barOf`, `barToTick`, `barsOn`) and never divide by `ticksPerBar`: that of the timebase is the meter the
song begins in. `meterAt` has the beat and bar of a place, `inMeterAt` counts how long something is.
The grid begins anew at each bar line (`gridAt` in `editingContextStore.ts`), so an eighth in 7/8 and a
quarter in the bar behind it are both on it.

## A loop played like a show

`src/song/show.ts`, `src/song/unroll.ts`, `src/components/Arrangement/LoopRoll.tsx`.

While a loop goes round, its rounds are remembered as they were heard: which tracks and clips were
silent and from when on, what was played into it, where hands had its levels and dials. Nobody arms
anything. Once something was done in it, a small roll hangs at the loop's end, thicker with each
round. **Pull it to the right and the last rounds come off into the song**, one after another; a
press lets off all of them. What lies behind the loop makes room, and the loop is as long as all of
it.

- **A gap is a track that was silent**, and a mute a hand meant for a beat is on the beat (120 ms).
  What came the same round after round stays one clip that repeats, a dial or a level that was
  turned has a line of automation, and the last round ends as the loop is now.
- **It is heard as if nothing happened.** The song, the loop and the playhead change as one: what
  plays goes on in the last round, with every note that is on (`transport along`, see
  [the requests](../core/docs/service.md)). Undo puts it back into the loop at the same place of the
  music. So does `goesAlong` in `show.ts`, for an undo and a redo later on.
- **Listening is no show.** Rounds count from the first thing done on, with the one before it, and
  up to four more after the last. Another loop is another show. A show is not saved, only what was
  pulled out of it is; what is wired on the canvas meanwhile is the same in every round.

## What comes on the bar line

`src/song/bringIn.ts`, `later` in `arrangementStore.ts`, `core/oj-timeline/src/cue.rs`.

A track comes in or goes out **exactly on the next bar line** when its `M` is held for a moment, by a pad
(`bring.<track>` in what a device's buttons do), and in words: "bring in the drums", "drop the bass". Its head
fills with its colour until the line is there. Pressed again before that, it stays as it is. A short press on
`M` is at once, and while the song stands all of them are.

Any change of the music can wait like that, for any bar: it is how an agent plays a set. It writes `at 17` or
`at next` above its lines (see [Agents in Openjammer](agent-tools.md)), and a part that goes round is written
anew while it sounds. The engine has the song that comes ready ahead of time and changes to it on the frame of
the bar, so it does not matter how busy the page or the agent is. What waits is no part of the song yet: it is
not saved, and once it has come it is one step, like any other.

## The surface, top to bottom

- **The transport** floats in the middle above the dock's edge ([shell.md](shell.md)). Nothing of
  it is on the timeline.
- **The ruler.** Press to put the playhead there, drag along to scrub, drag up or down to zoom
  round the pointer, double-click for the whole song and again for where you were. Hold still
  and the song opens there ([Room in the song](#room-in-the-song)). The strip on
  its top edge is the loop: drag across it to loop a stretch, press the loop to turn it off or
  on, drag its ends. `L` loops what was just played, else what is chosen, or the whole song, and again turns it off and on, and so does the loop beside Play, which is there once something was played or is in the song. Sections have a row above the bars once the song has one.
- **The corner** left of the ruler has the export once there are clips. What the
  hand would do differently now stands there too, only while it is so: a tool other than the
  hand, ripple, snapping turned off, a chosen grid. Press it and it is as before
  (`HandMarks.tsx`).
- **The lanes.** The name of the instrument, on a head that is as full of the track's colour as the
  track is loud. Pull it sideways for its level, up or down to move the track; press the strip for
  another colour, double-click the name for another name. Mute, solo and pan come when the hand does,
  and stay while they are on; the rest is in the ring under the right button. A clip says a name only where it has another one than its lane, such
  as a recording's or one it was given (`src/song/clipName.ts`); in a lane where none does, the
  notes have the room. Header width 160 to 320 px, lane height 28 to 480 px.
- **An automation lane** opens under its track: the dial's name and where it is now, and its line.

**One view of time.** The viewport in `editingContextStore` is the one truth. A scroll and a zoom
write it, and before the next paint the scroller is put where it says (`useTimelineView.ts`), so
clips, ruler, grid and playhead are never drawn for two different places. Keys and double clicks
glide there; the wheel and the hand are followed at once. Quick presses of `=` and `-` add up.
Every x comes from `crispLineX` (`src/song/rulerMarks.ts`), so a clip's edge lands on its bar
line at every zoom.

**Inside a clip** the timeline is still the timeline: the same ruler, the same grid, the same
playhead, one clip open in its lane. See [Inside a clip](#inside-a-clip).

**What comes and goes** over the field (the drag's ghost and readout, the snap line, the marquee,
the range, the playhead's line) lives in one pane, `.arrangement-field-overlay`, that is clipped
to the field: above the clips, never on the chrome. It is moved inside the scroll event, not a
React render later. The drag's readout is kept whole inside it.

A transport or recording failure is said on the transport and in a live region, never in a dialog
or a banner that pushes the ruler away (`TimelineNotices.tsx`).

## The level stands behind the effects

As on every mixing desk (`src/core/faderLast.ts`). A track that shares its speaker with others has its
pan and level on its own sound, behind the effects that sound goes through alone: the level turns what
is heard and not how hard it goes into them, and a mute takes their tails with it. Each edit of the
cables moves the mix along, in the same step of undo. Where the sound goes two ways, to a speaker and
to an echo beside it, the mix stands before the two, and turns both. A song made before keeps the
place its mix has until its effects are changed.

## Groups

A group is a track that others go `into` (`src/song/groups.ts`). Their sound goes through it, so it
has one level, one place between left and right, and the effects that stand on it. There is no
other thing to learn: a group is a folder, a bus and a fader at once.

- **Hold a track on the middle of another** (`carryLane.ts`), as two icons are on a phone, and the two
  go together: into the group it is held on, or a new one of the two. A hand that only passes by puts
  the track above or below as ever. Let go among the lanes of a group it is in that group, and let go
  outside of them it is out again. A group is carried with all in it, and goes into another.
- **`Ctrl+G`** puts the chosen tracks together, or those of the chosen clips, and `Ctrl+Shift+G` takes
  a group apart. Both are in the ring on a head too. A group with nothing left in it goes. Deleted, it
  takes all in it along; undo brings them back.
- **It folds into one lane** (`groupLanes.ts`): `E`, the arrow on its head or a double-click on its
  lane, and its tracks glide up under it. Its lane shows all of them small, folded or not. How far a
  group is folded is the view's, not the song's.
- **A stretch of time over a group's lane is a stretch of all in it**, so a part of the song is cut,
  moved or doubled at once.
- **Its colour runs down the edge of its tracks**, which stand in by a step.
- **Mute and solo** go through: a muted group is silent with all in it, a soloed track is heard
  through its group.
- **In the patch** (`src/core/trackGroups.ts`) a group is a `timeline.track` whose `sound` takes the
  ends of its tracks' strips, added up, and whose own strip stands on its `audio`. An effect on the
  group stands between the two. The canvas does not show it: the cables run on as if it were not
  there. The first track's way to the speaker becomes the group's. Taken apart, its tracks stay in
  the effects it had; one that leaves it goes where the group goes, without them.
  A cable drawn there from an instrument of the group, or from an effect of its own, leads through the
  group (`keptInGroups`); one drawn to anywhere else goes just there.
- **An effect on a lane**: with the head of a lane or a clip on it chosen, what is added from the field
  (`Ctrl+K`, or up in the ring) goes on that track, behind what is on it already. On a group it is for
  all in it.
- **An effect on clips**: with clips chosen, what is added goes on them alone (`src/core/clipEffects.ts`),
  one for each track they are on. Its card stands on the track like any other and is off; the clips
  name it (`through`), and the engine has it on while one of them is heard
  ([An effect on a clip](../core/docs/timeline.md#an-effect-on-a-clip)). Its name is in the corner of
  each such clip (`ClipEffects.tsx`): a press shows the card, the cross or Delete takes it off, and off
  the last clip the card goes too. The button on the card puts all of the track through it. A copy, and
  each part of a clip that is cut, keeps it on its own track. Moved or pasted to another track, a clip takes
  it along: a card like it, with its dials as they are, comes on that track, one for all the clips that
  come from there, and the card before goes when no clip needs it any more. Undo puts both back
  (`throughOn` in `src/song/through.ts`, `effectsAlong`). What is added behind such a card is for the
  same clips.

## An effect that tracks share

One reverb for the whole band is a lane of its own (`shared`, `src/components/Arrangement/sending.ts`).

- **The button in the corner of the ruler** puts in a reverb that every track is heard in a little at
  once, and pressed again a delay in time with the song. Both are in `Ctrl+K` too, as "Reverb for all".
- **With its lane chosen, the heads of the other tracks show how much of each goes there**, in its
  colour, where their level stands otherwise. Pull a head to the right for more. All the way down, the
  track does not go there at all. Choose any other track, and they are levels again.
- **It is taken behind the level of the track**, so one that gets softer or is muted does so in the
  reverb. A soloed track is heard with what it shares, so the lane has no solo.
- **Its lane is a track like any other**: a level, a place, mute, more effects behind the first, lines
  in the song. It takes no clips and goes into no group. Deleted, it takes its effect along, and the
  tracks sound as they did before.
- **In the patch** (`src/core/sends.ts`) each part goes through an `audio.send` into the `sound` of the
  shared `timeline.track`. The canvas shows it as a cable from the instrument to the effect. Its
  `amount` is an input like any other, so a line in the song, a knob or a slow wave can turn it.

## The master

A song can have a master (`core/kinds/audio.master`), the last thing all of it goes through. The
button in the ruler's corner, beside Export, puts it in and takes it out again. It is a card on the
canvas like any effect, and a lane that stays in sight under the tracks (`MasterLane.tsx`).

- **The lane draws how loud the song is**, all along, as it is played (`songLoudness.ts`), and its
  head says how loud that is as a whole, in LUFS. It is known where the song was played, and until
  the page is closed.
- **One line turns the whole song up or down**, held as the line of a clip is. The picture goes with
  the hand: what will be louder is worked out from what was heard, and what the ceiling then holds
  down hangs from the top. So one pulls until it just shows. Played again, it is what was heard.
- **All that is added goes before it** (`src/core/master.ts`): a new instrument, a new track, a sound
  that is dropped in. An effect added with the master chosen, or with nothing chosen, is for the
  whole song and goes before it too. A recorder takes what comes out of it. A cable drawn to the
  speaker by hand goes past it, as drawn.
- **A track's level never stands behind it** (`faderLast.ts`), also while the song is one track.
- **A finished song to compare with** (`src/core/compare.ts`) is dropped on the lane, or chosen with
  the button in its head. It is a track that stands beside the song (`aside`): moved, cut and undone
  as any other, but in no group, with no level of its own, and not counted for how long the song is.
  Its sound goes past all that is done to the own song. The same button, or `C`, then lets one of the
  two be heard, the other steps back. The master makes both equally loud. Which one is heard is no
  edit: no step of undo, and an export is always of the own song.

## The song document and playback

`Arrangement` in `src/song/types.ts` is the persisted source of truth. MIDI and audio
sources own media; clips are windows onto those sources; tracks bind clips to graph refs;
locations describe sections, marks, loop/punch and song ranges; automation lanes target
addressable graph or mixer parameters.

The engine keeps the song beside the patch and plays it. `src/core/coreSong.ts` writes each
edit as lines of that song and reads the engine's own changes back, so preview and export play
the same song.

**Play starts where you point** (`pointed.ts`). A press in a lane or on a clip puts the playhead
there, and a stretch of time puts it at its start. A drag, or a press with `Shift`, `Ctrl` or `Alt`,
leaves it alone. A song that plays is not thrown off by it: a quiet line shows where Stop will go
back to. Pressed twice, an empty bar becomes a clip with the playhead at its start, and a clip is
gone into ([Inside a clip](#inside-a-clip)).

**Stop goes back to where you put the playhead.** `Space` and the transport's button make the Songs that Stop stopped begin again with the next Play, except those you stopped yourself and those the timeline has by now.
same call: play from the playhead, and stop there again. So a phrase is tried again with two
presses. To jump while it plays, press the ruler there. Without a loop
the song plays on past its last clip, so there is always room to play into. A loop is there only
when the song has a `loop` location.

Saved projects carry the normalized arrangement alongside the visual graph. Entity ids
are deterministic and `normalizeArrangement` is idempotent, so reopening a song preserves
its result.

## Arrangement editing contracts

The song that the first Play begins is no step of undo. `Ctrl+Z` after it takes back the player's own
last step, a card added before Play for one: the step is moved on the patch as it was without the
song's track, and the track is put round what is left (`src/core/underSong.ts`). The song plays on.

Every committed edit is a serializable `Verb` from `src/song/verbs.ts`. `applyVerb` returns
an exact inverse and `applyVerbs` makes a batch one undo step. Pointer previews may be
transient, but drop/commit always enters this command log. The same laws are pinned by the
BC contract tests:

Agent edits requested during a live performer gesture queue without interrupting it, then
apply atomically as their own undo entry when the gesture ends. A rejected queued edit is
reported in the transport status and in the next `describe_arrangement` result.

- Grid units and magnetic snap are BC-05/06. A drag begins only after BC-12's movement
  threshold and dominant axis is established.
- A clip's edges show their grip under the pointer, chosen or not, and take the drag within 10 px
  (18 by touch, never more than a quarter of the clip). What snaps is the edge in the hand. The
  end of a clip of notes goes as far as it is pulled: past its last note is room for more. The
  start stops where its source does, so the notes never slide.
- **A clip repeats when it is pulled off its roll.** At the end of a clip under the hand, or of the
  one chosen clip, stands a small roll. Pulled, the clip comes off it again and again, and each
  seam between two rounds holds for a moment (14 px, `Ctrl` is free). A press lets off one round
  more, the arrow keys one more or less. Pushed back into the first round it plays once again. It
  stops at the next clip. The rest of the edge still trims (`ClipRoll.tsx`).
- **It is one clip and its notes are there once**: `round` is how long the loop is, `into` where in
  it the clip begins, both in ticks, and every question about them is answered in
  `src/song/rounds.ts`. So a clip that is cut, trimmed or moved sounds as it did. Inside it every
  round is there and any of its notes can be taken: what is done to one is done in all, a note that
  leaves at the end comes in at the start, and what is played over it joins the round. For a fill,
  split the clip: what is cut off a loop gets notes of its own.
- Move is Slide by default (BC-09); Ripple is explicit (BC-10): what comes later on the clip's track goes
  along in time and stays on that track, also when the clip itself is pulled to another. Trim and split preserve
  source-window meaning (BC-17/20); slip moves content under the clip (BC-19).
- Nudge is grid-aware (BC-21). Object and range selection are exclusive (BC-23), and
  range delete/split preserve material outside the range (BC-25).
- Selection, cut, copy-drag, paste and repeat-paste remain atomic and clipboard-safe
  (BC-14, BC-26–29). Delete does not unexpectedly replace the clipboard. What is copied goes
  right behind the original, again and again, until one points somewhere else: then it goes
  there. What is cut comes back to its place first.

### A track's voice: `setTrackRef`, `addGraphNode`, `removeGraphNode`

A track's `ref` names a node in the SONG's own graph (`arrangement.graph`: on the core, the
instrument its `timeline.track` node is wired to). A track whose ref resolves to nothing is
**unbound**: it makes no sound, whatever else is true of it. A track drawn on an empty page starts that way by construction.

Three verbs make binding an ordinary reversible edit:

- `setTrackRef { trackId, ref }` — point a track at the node that voices it. Inverse: the
  ref it had before.
- `addGraphNode { node, connections? }` — put a node (and optionally its wires) into the
  song graph. Inverse: `removeGraphNode`.
- `removeGraphNode { ref }` — take one out, with every wire that touched it. Inverse:
  `addGraphNode` carrying the node AND those wires, so an undo restores the patch exactly.
  Both write `graph.connections` unconditionally, even empty: an optional key that appears
  and disappears cannot round-trip.

`trackIsBound` and `unboundTracks` (`src/song/trackBinding.ts`) are the same predicate the lane
header and the transport's error message read, so they can never disagree about which tracks
are silent.

**In the UI.** An unbound track's header says so before Play — the instrument chip reads
*"No instrument yet"* in warning ink beside its `⌄`, and the full sentence, *"No instrument
yet on Track 1 — choose one"*, is the button's accessible name (the visible half is what
fits at the 13px type floor; the `title` adds *"…so it makes no sound"*). Clicking either
half goes to the track's node on the canvas, where its notes are wired to an instrument. Mute,
Solo and Automation are hidden while unbound: all three act on a voice that does not exist.

The editing context owns grid, snap, tools, selection, focused viewport, and clipboard.
That keeps arrangement commands deterministic whether invoked by mouse, keyboard,
command bar, or agent.

### Wave 3 gesture and navigation contract

Every timeline drag uses one surface-scoped pointer lifecycle. Capture loss is non-terminal;
window pointer-up commits, while pointer-cancel, blur, Escape, and that surface unmounting
restore the exact pre-gesture document. Arrangement teardown never aborts a note's
gesture. Preview writes share one animation frame. The dominant axis freezes after the
4 px threshold (scaled 1.75 for coarse pointers), copy-drag is **Alt** held during the drag
and requires 12 px horizontally. Ctrl/Cmd during a drag inverts snap; it does not copy. The copy is
what is chosen afterwards.

**Below the last lane** a clip, or a copy of one, gets a track of its own, which rolls out under the hand
before it lets go (`LanesToBe`). It sounds as it did: the track brings a copy of its instrument as it is
set now, turned by what turns that one, and is heard where the track it comes from is, behind effects of
its own, set and turned alike (`beside` in `src/song/types.ts`, `src/core/trackLike.ts`,
`src/core/effectsLike.ts`), as is a track doubled with **Ctrl/Cmd+D**: the two are two channels, and the
fader of one moves nothing of the other. The curves drawn for a dial of its instrument or its effects are
drawn for those of the new one too. What more than one sound goes through stays shared, and as much
of the new track goes to the effects that tracks share. Clips of several tracks get one each.

**At the edge.** Whatever is held near an edge of the timeline, or past it, takes the
timeline along for as long as it is held there: a clip, a note, a frame, a stretch of time,
a loop, the playhead, a point of automation. The nearer the edge the faster, and faster
still for two seconds. A hand that took something beside an edge pulls towards it first.
`edgeScroll.ts` does it for every drag, through `ownPointerGesture`.

**Who owns a finger.** The field is one `overflow: auto` scroller, and a scroller claims
every touch that crosses its slop unless a descendant says otherwise — so until the
declarations existed the whole timeline was pointer-only in practice: a touch drag on a clip
went `pointerdown` → `pointercancel`, the gesture correctly restored the pre-gesture
document, and the clip never moved. Everything the hand **grabs** is `touch-action: none` —
the clip (and therefore its trim, fade and slip zones, which are descendants), the ruler
stack with its section chips and braces, the lane-height and header-width dividers, the track
head with its level, automation points, pan dials, and the notes, keys and
velocities inside a clip. The scroll container itself is `pan-x pan-y`, and
`.arrangement-lane` is deliberately left alone: empty lane ground is how a finger pans the
field, and a surface that cannot be scrolled by touch is worse than a time range that cannot
be drawn by one. Measured: a finger moves a clip and `scrollLeft`/`scrollTop` do not change;
a finger on bare lane ground scrolls the field and no range is written.

**The clip one is inside of owns its pointers.** It is drawn inside `.arrangement-lane`, so the
lane's empty-ground gesture leaves it out as it leaves out `.arrangement-clip`. Otherwise a press
on a note would also choose a stretch of the lane, and the note would not stay chosen.

Whatever is put down lands on a line of the grid, and the lines drawn are the ones it lands on.
The grid halves the beat for as long as its lines stand 9 px apart, and is the bar where a beat is
narrower than that; it never makes fifths or sevenths of its own accord. The edge of a clip or a
marker takes the hand from 18 px away, and wins a tie. It is disabled below 3 px per grid unit. Ctrl/Cmd held during
motion inverts snap, while Alt+Shift preserves the selection's relative offset. When snap
displaces the raw point by at least 1 px, the controller publishes the snapped tick and the
arrangement renders a positioned `.arrangement-snap-indicator`; its visual hairline styling
belongs to the CSS lane and is not part of this TypeScript round. This supersedes BC-06's
former flat 25 px law.

A drag over empty lanes, or in the upper part of a clip, selects a snapped time range; Alt+drag is object marquee, Ctrl toggles
objects in that marquee, and Shift extends. Section/marker chips write
`selection.sectionIds`, a section its time range too; Delete emits `removeLocation`. Double-clicking a chip's **label**
opens its inline rename; double-clicking the **uncovered** sections row creates a marker;
and **Alt+double-click anywhere on the sections row — including on top of a chip — creates
a marker**. Alt is needed because a chip's label fills the whole chip, so on a song whose
sections span every bar (Paper Sketch does) there is no uncovered strip left to press, and
without the modifier marker creation by hand would be unreachable there. Rename stays the
plain gesture because it is far the commoner act. The two are otherwise told apart by the
element the pointer was pressed on, because pointer capture retargets the synthesized click
to the capturing element. The sections row carries the affordance as a tooltip —
`With Ctrl it leaves a copy. Double-click to rename. Alt+double-click to add a marker.` — because a modifier nothing on
screen mentions is a gesture only its author knows. **Ctrl+M** creates a marker at the
playhead, or a section where a stretch of time is chosen, and `addMarker` exposes the same operation to the command/agent path.
Marker drag and inline rename use `moveLocation` and `setLocationName`; a section's drag uses `moveTime`. Draw tool B previews a ghost and creates
an empty MIDI source and clip as one `createClip` operation; a click/double-click creates
one bar.

### The tools

The same four letters for clips and for notes. They are keys alone: the hand does nearly
everything, and a tool that is held shows in the ruler's corner and in the pointer.

| Key | Tool | On clips | On notes |
|---|---|---|---|
| `V` | Select | click selects, drag moves a clip or marks a stretch of time | click selects, drag marquees |
| `B` | Draw | drag draws a clip (`createClip`) | drag draws a note (`drawNotes`); `Ctrl` with the hand does the same |
| `X` | Erase | click deletes the clip under the pointer, drag deletes everything the stroke sweeps (`deleteClips`) | the same (`eraseNotes`) |
| `K` | Knife | click splits the clip at the snapped pointer tick (`splitAt`) | click splits the note there (`splitNotes`) |

An erase stroke is **one** history entry however many objects it sweeps, and a stroke that
touches nothing writes nothing. A cut that lands on an object's own edge is not a cut: a clip
stays whole, and a note is cut right where the pointer is instead. After a cut the part behind it is
chosen, so what comes next is for one half. Both tools reach the
document only through the shipped ops, so `Ctrl+Z` behaves exactly as it does for a drag.

### The right button

`useTimelineRing.tsx`, `clipTools.tsx`, `../PianoRoll/noteTools.tsx`. It opens the ring of tools
that a card has ([shell.md](shell.md#the-hand-on-the-canvas)), round the hand, for what is chosen
if the hand is on it, or else for the clip or note under the hand alone. On the head of a lane
(`laneTools.tsx`) it is for the lanes that are chosen. The ways that cards, clips, notes and lanes share are the same: up asks, right makes another, down removes.

| Way | On clips | On notes | On a lane's head |
|---|---|---|---|
| Up | ask about it: the field opens above the timeline, over the hand | the same | the same |
| Right | another right behind (`Ctrl+D`) | the same | another track with the same clips, and an instrument of its own (`Ctrl+D`) |
| Down | remove | the same | the same; the instrument's card stays on the canvas |
| Left | mute, or let it be heard again | | the same |
| Up and left | cut it where the hand is | the same | its automation, or put it away |
| Up and right | go inside | | |
| Down and right | of takes, keep what is heard | onto the grid (`Q`), when one is off it | record into it, or no longer |
| Down and left | its takes, open under the lane | | |

On a line of automation: right makes it go in steps or glide, down takes it out of the song, left
silences it, and up and left puts it away.

The clip or note shows it before the button comes up: how far on the second one goes, where the cut
is, that it goes or goes silent. A cut lands on the grid, or right where the hand is when no line of
the grid crosses the thing. Held on open ground, or past the ring, the right button moves the view.
The menu key opens the ring on what is chosen, and a finger that stays opens it too.

### What is chosen is in sight

When an edit, a paste or an undo leaves something chosen and none of it is in sight, the view glides
to the nearest of it at the scale it has (`bringIntoSight`). While the song plays and the view follows
the playhead, the view stays with the music.

### A card and its lane are one thing

The card of an instrument or of a sound wears the colour of its lane (`cardLanes.ts`), so the eye finds
one from the other. A card that several tracks play wears none. Choose the card and its lane shows it
and comes into sight; choose the lane, or a clip in it, and the card shows it. One thing is chosen at a
time, a card or something on the timeline, of one kind (`src/song/chosen.ts`): Delete, Duplicate and
the keyboard mean what shows that it is chosen.

### Track headers, lanes and time

**The place under the last lane** is bare until a hand comes there. Then the next lane shows with a plus at
its front (`NextLane.tsx`). The plus, a double click or the right button anywhere below the lanes, and
"new track" open the shelf with what can play on a track. What is taken from it comes as one step of undo:
its card, its cables, and its lane, which is chosen, so the keyboard plays it. The lane the empty timeline
showed stays above it (`addTrack` in `src/song/beginSong.ts`). An instrument that came with its track goes
with it. A microphone's card is a step of its own.

Track names edit inline (Enter/changed blur commits, Escape restores), tracks
reorder with `moveTrack`, the header colour input emits `setTrackColor`, lane height clamps
to 28–480 px (Alt applies the drag to every lane; double-click restores the default 72 px),
and header width clamps to 160–320 px. The lane divider is the bottom 5 px of each lane; the header
divider is a 6 px column at the header's right edge.

The ruler is 30 px, and 22 px more once the song has sections (`rulerHeight.ts`, given to the
CSS as `--arrangement-ruler-height`). Its gestures round to whole ticks before they preview, so a
marker or an end of the loop never lands on a tick the model cannot say. A press is a place for
the playhead when it is let go, so the hand can still decide to zoom or to scrub; a press on the
loop's strip or a section is its own.
Arrangement shortcuts include E/Q level navigation, Shift+Space, Shift+Z, Ctrl+0, +/-,
Alt+G, Home/End, Ctrl+Left/Right marker traversal, Alt+Left/Right bar nudge, Up/Down clip
track moves, Ctrl+Alt+arrows spatial selection (Shift extends), V/B/X/K tools,
bracket-key grid changes, L/I/O/P/M/F/0, bare `=`/`-` zoom, Ctrl+M, Ctrl+E for room and
Ctrl+Shift+Backspace to take time out, and Ctrl+A. The zoom keys are **bare `=` and `-`**, not `+`/`-`:
`matchesKeyCombo` is strict on all three modifier groups, so `Shift+=` (which is how a
player types `+`) does not match `=` and does nothing.
`I` and `O` clamp the loop they set: the range is always at least one grid unit long and never
starts below zero, so `O` with the playhead at 1.1 no longer emits an invalid location verb.
Two documented deviations from the interaction spec: spec §4.2 assigns `M` to the mixer, which is
gone, and the code binds `M` to the metronome; and spec §4.3 assigns `K` to Velocity while both surfaces bind `K` to the knife.
Catalogue-backed actions are rebindable in the settings; the newer binding-set-local actions
use their documented defaults but are not yet listed in Settings. Follow-playhead defaults on in page
mode: crossing the rightmost 15% jumps to one-sixth from the left. Manual scroll, zoom, or
field interaction disarms it; play from stopped or F re-arms it. Reduced motion never stops
the playhead clock and adds no smooth-scroll animation.

## Inside a clip

Double-click a clip of notes, or press `E` on it, and you go into it. Nothing opens over or beside
the timeline: the stretch of time and the height of the lane move on one spring, the clip's picture
grows into the notes themselves, the end of the track's header becomes its keys, and the dock takes
more room if it is low (`useClipFlight.ts`). `Q`, `Escape`, the clip's own cross or a press
on the empty lane before it take you out, and the view is where it was: the same stretch, the same
scale, the same height, the clip chosen. All of it can be turned round at any moment.

- **One axis.** The notes stand on the timeline's own ruler, grid and playhead, so there is one
  zoom, one scroll and one place for every tick. A short clip opens whole; a long one opens at a
  size a hand can take, at the place that was pressed (`clipTimeView`).
- **It is as long as what is written in it.** The room behind its end, up to the next clip, is there
  to write in: a note put, moved, copied or pulled there takes the end along to the end of that bar,
  in the same step of undo (`withRoom` in `src/song/ops.ts`), and the view shows the whole clip again.
  Its end can be pulled as from outside; a press on it gives one more bar. A loop keeps its rounds,
  and what was cut off before stays cut off.
- **The keys** (`KeyBed.tsx`) stand where the header ends. They sound while they are held, a pull
  up or down moves through the pitches, a pull to the side makes the rows taller or lower. A track
  with a kit has the names of its drums there instead, and its notes are hits. The clip opens on
  the pitches it uses, an empty one on those of its track, or else of its instrument: a bass is low.
- **A note is its track's colour**, the fuller the harder it was played, with a rim that stands
  3:1 off every ground it can lie on (`contrast.test.ts`). As it sounds it is lit, flat, without
  a glow, and its key goes down, from the timeline's one shared frame.
- **The strip below** shows how hard each note was played. Draw over it to change it; with `Alt` a
  straight line from where you began.
- **Bends and vibrato** are in the same strip: the button beside it, under the keys, goes on from how hard
  the notes are to how far they are bent, and to how much they quiver (`BendStrip.tsx`). They are drawn
  as a strip is pushed, a stroke at a time: a bend holds on each semitone, `Ctrl` is free of that, `Alt`
  draws straight, the eraser lets go of the strip and a double click takes the line away. A bent note
  has a line where it is heard (`BentNotes.tsx`). In a loop the line is there once, as the notes are, and
  a stroke stays in the round it was begun in. A kit has no bends. Notes that are moved, copied or
  taken away inside the clip take along what was done while they alone were heard, and a note that
  stays is never bent by it (`src/song/bendsAlong.ts`).
- **Playing.** Going in takes the playhead to the clip unless it is in it already. In a clip too long
  to be seen whole it stands where one pressed, and that is the part one sees. What is played
  while the song stands still goes into the clip one is inside of ([What you play
  is kept](#what-you-play-is-kept)).

The hand on the notes: a drag takes a note, by its ends it gets longer or shorter, `Alt` leaves
the note and takes a copy, `Ctrl` is free of the grid, `Shift` adds to what is chosen. **A press on
empty ground puts a note there**, as long and as loud as the note that was touched last, and never
over the next one on its key; before that a faint one shows where it would go. **Held a moment, it
stays in the hand**: it is heard and goes up and down with it until it fits, and sideways it gets
longer or shorter. While the grid follows the zoom, a long note begins on a broader one than one
sees: one for a bar on a beat (`beginsOn`). A quick pull over empty
ground is a frame that chooses, and with several notes chosen that are no chord a press only lets go
of them. A double
click on a note takes it away. `Ctrl` and a pull, or the pencil (`B`), draws a note as long as the
hand goes; on a kit it paints hits along the grid, and with `Shift` it paints notes one behind the
other on a key. The wheel goes up and down the
keys, `Shift` along the song, `Ctrl` zooms time, `Ctrl`+`Shift` the rows, and `Alt` plays what is
chosen harder or softer.

**The song has a key.** It is found from how long each pitch is heard (`src/music/key.ts`), and it
stays while notes are put in until another is clearly likelier. Its name stands beside the clip's
cross, the rows that are not in it are shaded and its root has a line. A press on the name opens one
octave of keys and the scales to set it, which the song keeps (`key` on its `song` node); Find goes
back to what the notes say. Stay in key holds the hand: a note goes up and down by the key's steps,
all that is chosen with it by as many, and a new one lands on the nearest of them.

**`C` makes a chord on every chosen note**: the key's triad, then the same turned over (its lowest
note goes on top) twice, the seventh, the ninth, and the one note again. A chord of the player's own
only turns over, and once round it is where it was.

**With a chord in the hand, a press puts it down again** from the key under the hand, as a chord of
the song's key (`chordFrom` in `src/music/key.ts`): the first is built, and the rest of the
progression is a press each. All of it is seen before, faint, and heard. `Escape` lets go of it, and
a press is one note again. Held a moment, the chord goes up and down with the hand like a note.

**Several notes are taken as one.** A frame stands round them (`HandFrame.tsx`). The grip at its end
draws them apart or together in time, on the grid; the leaning one at its lower corner strums the
chords in it, to the right from the lowest note, to the left from the highest, and they still end
together. `U` chops notes along the grid, and `J` joins them: what is struck again and again becomes
one note, and a tune is held from note to note. Chord, chop and join are in the ring too.

**The other tracks show through**, faint and in their own colours, behind the notes (`GhostNotes.tsx`),
but for drums, whose rows are no pitches. `Alt+V` sends them away.

**A key sounds once at a time.** A note put on a key that another note holds takes its place,
whether it was drawn, moved, copied, made longer, transposed or put on the grid: what was there
ends where the new one begins, begins where it ends, or is gone when it is covered. It is worked
out from the song as the gesture found it, so what a drag only passes over is whole again
(`takePlace` in `src/song/ops.ts`; the assistant's edits go the same way).

### Key resolution and the `inherit` allowlist

Resolution is inside-out and, in order: an editable target or a native text copy yields
outright; a live pointer drag consumes everything except Escape; then the focused binding
set, each enclosing DOM surface outward, the active app surface if it is not already in that
ancestry, and finally the global sets. The first entry whose combo matches, whose `guard`
does not return `false`, and whose `run` returns `true` wins and calls `preventDefault`.

**Fall-through is allowlisted, not blanket.** Only the innermost surface runs its whole set.
An enclosing surface contributes just the entries flagged `inherit: true` on the
`BindingEntry`. From inside a clip these are the timeline's own: undo and redo, `Space` and
`Shift+Space`, `Ctrl+M`, `Escape` and `Q`, the zoom keys, the grid (`[`, `]`, `Alt+G`), the loop
and the places in the song, and the tools `V B X K`. What changes clips is not among them, so
Delete, the arrows and `Ctrl+D` can only mean the notes.

With the hands on the canvas and the timeline in sight below it, the keys about the song itself
answer too: the loop and its ends, the click, the start and the end, and playing what is chosen
(`fromCanvas` on the entry). They come after the canvas' own keys and before the global ones.

The keys for notes are one `surface: 'pianoroll'` set (`useNoteKeys.ts`). With notes chosen, the
arrows move them, `Alt` with up and down goes by octaves, `Ctrl` with up and down plays them harder
or softer, and `Ctrl+Q` puts them on the grid; with none chosen the arrows go from note to note.
`Escape` lets go of what is chosen first and goes out second.

`T` arms step entry: `a w s e d f t g y h u j` are the keys from C up, `Space` and `Backspace` go a
step on and back, `Z` and `Shift+Z` change the octave, and the tools' letters wait until it is off.
`Escape` ends it. It goes on behind the end of the clip, which grows with it, up to the next one.

The arrangement playhead, record ghost, what runs along the lanes' heads and the lit notes and
keys all write from the shared timeline animation frame rather than independent loops.

Structural edits while playing preview visually. A pull at a level and at a line of automation is heard
while it moves. Failure preserves the last good sound. Agent edits that
arrive during a performer gesture queue and apply atomically afterward as their own undo.

The note laws are BC-30–37: drawing is one overlap-aware batch; a multi-note move uses one
clamped delta; edge handles follow the shared hit-zone rule; velocity and transpose reject
an invalid whole gesture instead of partially corrupting it; step entry lowers to ordinary
note verbs; quantize uses fully quantized edges for duration. A note that is drawn or taken plays
the track's own instrument in the engine rather than introducing a preview synth.

## Levels and automation

How levels and automation reach the engine is above, in "How loud, and where" and "Automation". Gain is
stored in dB and pan as `-1…+1` in the document. Point movement and guarded range replacement
follow BC-39/40, including collision stops and commit-time thinning.

## Recording

Tracks can be armed for MIDI and for sound, in the desktop app and in the browser. Count-in and click
belong to the transport timeline. A recording pass commits clips and sources through the
same reversible arrangement verbs as manual editing. Loop recording stacks takes with
increasing `layerIndex`; the highest layer is the current take.

**On the core.** Arming a track sets its `timeline.track` node's `arm` to 1 and, when
nothing plays into it, wires the first `midi.in` (else a `keys.in`, made if there is none)
into its `input`. What comes into `input` is always played on to the track's instrument.
Record sends `record on` (with `punch=a-b` when punch is on) and plays; the engine notes
each note on the beat of its own frame, through the transport's tempo map, and makes each
pass (to stop, pause, `record off`, the punch end, or a loop wrap) a `Take N`: a MIDI
source and a clip, which arrives as `took <track> <clip> <source>` and is one step of
undo here. A pass over earlier clips gets the next `layer`, and the highest layer is the
one heard where it lies. Its notes are drawn as they are played (`src/song/takenNotes.ts`). While recording, an armed track does not play its own notes
inside the punch. Every note is also a line of a journal beside the song
(`<patch>.song.take`), flushed to the disk off the audio thread, so a take survives the
engine being killed: the next start makes it into the song and says so. The click is an
`audio.click` into its own `audio.out`, muted when the click is off; count-in is the
transport's (`transport count N`) and is heard through a second `audio.click` whose level
is the transport's `counting`. Recording from a pad or a key binding is not on the core yet.

**Audio on the core.** **Record audio** on an empty song arms its track for sound: the
page adds an `audio.in`, an `audio.recorder` (`<track>-rec`, `seconds=600`) whose `start`
and `stop` come from the track's `start` and `stop` triggers, and its mix into the speaker
for the track's `audio` output; the track then shows the recorder as its
ref. Each pass starts and stops the recorder on its exact frames, and the take becomes an
`audio` source in the song (its bytes a blob beside the patch, its id from its content, its
waveform peaks in the song) and a clip placed where the pass began, one step of undo like a
MIDI take. The track's `audio` output plays the audio clips through the transport's tempo
map, at the sound's own speed; sounds are read and decoded off the audio thread. While a
pass records, what the recorder holds is kept beside the journal
(`<patch>.song.take.<pass>.f32`), so a killed engine's take is recovered on the next start.
There is no input latency compensation for a recorder yet; taking it away on the canvas
makes its track a MIDI track again.

**A voice.** Record (or "record mic") is enough: a microphone that is chosen, was sung into last,
or is all there is on the canvas gets a track of its own, and its sound goes through that, ahead of
its effects, so the take is dry. Record opens the microphone first and says why where it stays shut;
one that would come out of the speaker as it is sung is not opened by it. In the browser version the
take is what the ink heard (`docs/browser-core.md`, "Recording"): it is on the beat it was sung on,
with the way through the sound card taken off, and a breath or a pickup before the first beat is in
its lead, where the clip's edge finds it. All of it is kept from there to Stop, however quiet.
Sung again over the same bars it is the next take, a layer above, as the engine makes one.

### Choosing the best take

`src/song/takes.ts`, `TakesView.tsx`. Clips that lie over each other on a lane are takes: the highest
layer is heard. **A take stays whole.** Where another than the topmost is to be heard, a part of it
lies over them all, a *pick*: an ordinary clip that shows what the take shows there. That it is a
pick is seen from that, not written down, so every other edit goes on working, and the engine knows
nothing new.

- **`.` and `,`** go to the next take and to the one before, for the stretch of time that is chosen, or
  for where the chosen clips lie. A stretch stays chosen, and in place of a clip the one that is
  heard now is, so the keys go on while a loop plays and the ring is that of a clip. Chosen
  tracks go together: the microphones of one drum kit. Sounds that are heard at once become takes
  this way, one heard after the other. The passes of one loop go as far as the longest of them, also when the
  last was stopped early: behind a shorter one, what was heard there before goes on.
- **The badge** at the end of a clip says which take of how many it is. Press it (or the ring, down and left) and
  the takes lie open under the lane, the oldest first: swipe over one and it is heard there, press
  one and it is heard as far as the choice under the hand reaches. What is not heard is veiled.
- **To keep what is heard** and be rid of the rest, the ring, down and right.
- Takes that were chosen from are moved and doubled as one, and a clip that lies whole under others is not
  drawn on the lane.

## Export

**Export** opens the finished-file dialog: WAV or FLAC, 16 or 24 bit, or 32-bit float for WAV,
44.1 to 96 kHz, with a fixed or automatic release tail, on the desktop and in a page. The engine
renders the patch and its song while the patch plays on (`render` in
[core/docs/service.md](../core/docs/service.md#rendering-to-a-file)), and the dialog reports duration, peak and clipping instead
of hiding a bad bounce. The loop, the count-in and the metronome are for practising: a file never
has them, and Export works while they are on.

`oj render`, from `core/`, writes a patch and the song beside it without a sound card:

```bash
cargo run --release -p oj -- render my.oj --seconds 30 --out song.wav
```

**Each track** writes a file of every track beside the song's, for a mix somewhere
else: as one zip in a page, into a new folder on the desktop. A track's file is what it adds to the
song, through its effects, its level and its groups, and without the master. All files begin at bar 1
and are as long as the song's, so they line up wherever they are put, and laid on each other they are
the song before its master. A track that is not heard, a group (its tracks have files) and a finished
song to compare with have none (`src/components/Export/trackFiles.ts`). A MIDI file with the notes and
their bends, the tempos, the meters and the marks lies beside them (`src/song/files/writeMidi.ts`): Pro Tools, Ableton Live
and any other program take the song from these.

**Other program** writes one file, a DAWproject, which Bitwig Studio, Studio One and Cubase open as
a project of their own (`src/song/files/writeDawproject.ts`, `src/components/Export/otherPrograms.ts`).
Those have none of the instruments and effects here, so each track plays its file, and its notes or clips
lie on a muted track under it, to go on with. The tempos and meters of the song are in it, and a sound that
follows them follows them there. The groups are there at 0 dB, for the files went through
them. A track that is not heard has its clips and no file. The desktop app makes the zip itself, from the
files beside the patch (`core_save_packed`).

Export does not yet freeze a track. A hosted plugin's latency is made up
for, so tracks stay in time with each other. What a plugin that stops does to the sound is in
[plugins-hosting.md](plugins-hosting.md).

## Agent parity

An agent reads the song with `read_song`: stable ids, ppq, bar positions, tracks, clips,
note detail, sections and automation targets. It changes it with `edit_song`, an ordered
batch of the same operations the interface uses: track and clip edits, grid and nudge, range
editing, notes, mixer and automation, loop and punch, and recording controls.
`addMarker { atTick, name? }` is the marker operation shared with Ctrl+M and ruler
double-click. One bad operation lands none of the batch, and a batch is one Ctrl+Z step.
`export_song` renders the song as Export does.

## Honest gaps

The DAW is usable end to end today: arrange, edit notes, mix and automate playback, record,
preview, save/reopen, and export. The remaining named gaps are deliberately narrow:

- take-lane expansion and comping UI;
- Settings catalogue/conflict entries for the newest binding-set-local timeline shortcuts
  (about 25 ids, including every `arrangement.tool.*` and `pianoroll.*` action), so those
  cannot be rebound or conflict-checked yet;
- the track colour still uses a native `<input type="color">` (dressed as a swatch showing
  the track's *effective* tint) rather than the 8-swatch popover; the native picker is the
  only one that reaches the OS palette;
- `--acc` and `--acc2` are near-isoluminant by design (oklch L .66 light / .72 dark), so the
  accent **selection ring on a note** is 1.0–2.0:1 against the note's own fill and the
  selected state leans on the ring plus the focus halo outside it, not on the ring alone.
  The same question applies to the selection outline over a tinted clip fill (2.98–3.04:1 in
  light). Both are spec-level colour decisions (§2.5 / §2.7), not local CSS bugs, and both
  are recorded by gates in `Arrangement/__tests__/contrast.test.ts`;
- bare `ArrowUp`/`ArrowDown` are consumed by the clip track-move binding even with nothing
  selected, so they do not scroll the field natively — verified still true
  (`ArrangementSurface.tsx` returns `true` from that handler regardless of the selection);
- group-edge magnetic anchors for multi-clip drags;
- stems and reversible track freeze.

These extend the shared `Arrangement` and verbs; none requires a parallel DAW model.
