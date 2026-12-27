# The shell: one canvas, a dock, a pill

There is one canvas and it is the whole window. Everything else lies on it and gets out of the
way. The rules, in the order they win:

1. **The canvas is always there.** Nothing replaces it. The timeline is an add-on docked below
   it; the canvas runs on behind the dock and slides up to stay in view.
2. **A bare start.** A new project is a keyboard, a synth and a speaker, an empty timeline, and
   nothing to answer first. `2` switches its keyboard on, and the letters are notes: those its
   keys show, and not `L`, which loops the song. With Shift a letter is never a note and always its
   shortcut (`Shift+E` goes inside), and a hint shows it so while the keyboard is on.
3. **Show, then say.** A thing teaches by moving: in the Explain mode a hand does it on the very
   thing. Words and shortcuts live in one place, the hover hint and the Explain mode
   (`src/hints.ts`), never on the chrome.
4. **What is fine says nothing.** Status shows only when something is wrong, or when there is
   something to do about it.

---

## Opening

Until the app has come, the page is its empty canvas in the theme's colour, with the name where the
top bar has it (`index.html`): nothing flashes and nothing jumps. The desktop window opens in the
same colour (`src-tauri/src/paper.rs`). The first cards show where they stay (`surfaceMemory.ts`),
and the "+" of an empty canvas waits until the project has been read.

## The first patch

`core/examples/start.oj`, opened by the page (`FIRST_EXAMPLE` in `src/core/web/webCore.ts`) and
by the desktop app (`src-tauri/src/core_engine/mod.rs`) alike, as "Untitled". The letters of
the computer are shortcuts. They are notes only while a Keyboard card (`keys.in`) is switched on, by
its number (`2` to `9`) or a press on that number on the card, and only in the rows chosen on it;
`Esc` or `1` switches it off (`src/core/coreKeys.ts`). With none on, a letter that does nothing
shows how: the number on the cards goes down by itself, and for a moment the letters stand on the
keys they would play. A browser starts sound on a person's first
touch, and that number is one.

**Starter sets** to begin from instead, at the foot of [the songs](#the-songs) and in the field, in the page and in
the desktop app (`src-tauri/src/core_engine/starters.rs`): Beat, Loop station, Lofi and Night train, each a patch in
`core/examples` with its layout beside it, the last two with their song too. Night train is a whole one
(four and a half minutes, seventeen instruments, groups, automation, a tempo that moves): what to open to try
something on a real song. Each waits for Play, opens whole and
in sight, and has a keyboard to play over it.

## A card at rest

`packages/oj-ui/src/components/NodeShell/`, `NodeWrapper.tsx`, `src/components/Canvas/cardRoom.ts`,
`src/components/Canvas/stepAside.ts`.

A card shows its name, its face and the sockets in use. One click opens it in place: every socket,
the rarely turned dials, the numbers. The socket a cable would most likely go to is there with nothing
in it too: the notes of an instrument, first of all, else the sound or the picture (`restSockets.ts`).
A cable held over a card brings out the sockets that speak what it carries, each where it stays; one that has a
choice of dials opens the card, and so does keyboard focus. One card is open at a time; the canvas slides along so that it stays clear of
the transport and the dock, steps back for one that is taller than the window, and goes back to
where it was as it closes.

**It pushes what lies beside it aside** (`stepAside.ts`). Its edge moves the cards it would cover, on
the side they lie on, and those the ones behind them; as it folds up they come back. That is only on
screen: the patch has every card where it was, and there is nothing to undo. A card taken by the hand
from where it was pushed to stays where the hand puts it. While a button is down nothing slides by
itself (`pressed.ts`), so what was pressed is what gets the click.

**No card lies on the edge of another** (`waysOff` in the same file). One that is laid there slides
off, and one that is wider than whoever placed the next one knew pushes that along, far enough for a
cable between them to be seen. This too is only on screen. A card laid well over another stays there.

**An open card says each input once.** An input the card draws a control for has its socket at that
control (`Jack`): under a dial, before the name of a row. The list at the top holds the others, such
as notes and sound. `src/core/faceInputs.ts` says which is which, and the control draws the socket it
is given (`src/components/Nodes/sockets.ts`).

**What passes a signal on closes behind itself.** Take an effect, chords or an arpeggio off and what
went into it goes to what heard it (`src/core/passes.ts`). Added, they go on the cable by
themselves (`playsAtOnce.ts`): an effect behind the sound, what changes notes before the instrument.
A tuner takes nothing out of the way: it listens beside.

**A dial that chooses says the word.** `C major triad` stands under three dials, not their names
(`CHOICES` in `liveFaces.ts`); the name is in the hint.

**A dial that a cable turns, turns.** It moves with what the cable brings, its tick in the cable's
grey. No hand can turn it: pulled at, it gives a little and springs back (`PortDial.tsx`, `Knob`'s
`driven`). Several wires from one node go into a card as one cable, at one socket, and light the
sockets of the dials they turn. Pulled from a dial's socket, only that wire comes.

**One fader turns many dials between two moods** (`ctl.morph`, `MorphFader.tsx`, `src/core/morph.ts`).
Added, it stands on the right and listens: a dial turned anywhere on the canvas joins it, and is on the
left what it was and on the right what it was turned to. The card draws a line for each dial from one
to the other. Sliding the fader ends the listening, so that on stage a turned dial is only a turned
dial; the plus at an end goes there and listens again. A dial that joined is still the hand's: it goes
where it is put, and the end the fader is nearer to gives way. Its cable is pulled out like any other.

**A dial can move by itself and still be turned** (`ctl.sway`, `src/core/joins.ts`, `Swing.tsx`). A slow
wave (LFO, Cycle), an envelope or any sound pulled onto a dial moves it around where the hand has it, and a
hand or a line of the song goes on turning it. A band around the dial shows how far it swings, with a mark
where it is now: pulled up it swings further, down less, and through nothing the other way. The picture of a
sound moves along, and its bead stays with the hand. What does it stands on the cable and has no card.
A cable that turns the dial, such as that of a device's knob or of the fader between two moods, stays beside
it, whichever was there first: the dial shows where the knob has it, and the band swings around that.

**A dial that the song turns, turns too**, and a hand on it writes into the song. What a hand does to
any other dial while the song plays hangs under its card as a small curve, and a press puts it in the
song ([timeline.md](timeline.md#automation-on-the-core)). One hook says where a dial stands and who
turns it (`useDialled.ts`): a cable, the song, or the hand.

**A control is what it is.** What is on or off is a switch, what chooses shows its choices, what counts
goes by ones, and only an amount between two ends is a dial ([node-standards.md](node-standards.md)).
A switch that was flipped leaves the computer's keys to the instrument.

**Its header has the colour of its lane** in the timeline, more of it while either is chosen
([timeline.md](timeline.md#a-card-and-its-lane-are-one-thing)).

**Its name is changed where it stands** (`CardTitle.tsx`): a double click on it, or `F2` for the card
that is chosen. The words do not move and the field has no frame, only a line under them. Enter or a
press elsewhere gives the name, Escape leaves it, and an empty one gives the card back the name of
what it is. An instrument and the one track that plays it are renamed together while they are called
the same (`src/core/names.ts`).

## The shelf

`src/components/Ask/Shelf.tsx`, `src/components/Nodes/drawn/toys.ts` (the pictures), `commands.ts`
in `Ask` (what is on it).

What can be added is a shelf of small things, not a list of words. It is there where the field opens
over the paper, until a word is typed.

- **Each is its card, small**: drawn by the same lines as the card's own face, and what it does is
  seen when the hand is on it. The delay repeats, the kit is hit, the loop goes round.
- **Each has its place**, for the hand to learn: what makes sound, what brings it in and out, what
  changes it. Behind them comes what else the person adds, the most used first, and what their
  add-ons and plugins bring. The small parts of the core, a gain or a mixer, are found by name.
- **It is pulled out by hand.** The card hangs from the hand, as large as it will be, and lies where
  it is let go. Over a cable for sound an effect shows its two plugs, and let go there it goes into
  that cable. A press adds it where the field was opened. Both are one undo.
- **It goes onto the timeline too** (`goal.ts`). The card makes itself small there. An instrument let go
  anywhere on it has a track of its own, whose place shows while it is held; an effect goes on the lane
  or the one clip that lights up under it.
- Down goes to the shelf, the arrows go along it, Enter adds.

## Going inside

`src/components/Canvas/flight.ts` (the way), `camera.ts` (its arithmetic), `miniature.ts` and
`Nodes/Porthole.tsx` (the window), `src/store/canvasNavigationStore.ts` (which level is in view).

- **The inside is in there.** A card you can go inside has a window with its inside in it, small,
  each card where it stands inside. Going in is one straight zoom into that window; coming out is
  the same way back, and ends at the card you went into.
- **Many hands on one door:** a double click on the card, its window, `E` (on the chosen card, or
  with none chosen on the one under the pointer), the ring, or a pinch into the card. Out again with
  `Q`, `Escape`, the path in the top bar, or a pinch the other way (`goInside.ts`).
- **Nothing in there?** Then the card itself is the room: it opens and spreads out sideways until it
  fills the canvas, its picture on the left and every dial beside it, and the song stays in sight
  below. `Q`, a double click or a press on the paper folds it up again, open or closed as it was, and
  the canvas goes back to where it stood (`cardRoom.ts`). `.is-room` in `NodeShell.css` lays out any
  card made of a face and a fold; a kind does nothing for it. A MIDI device keeps its own drawing and
  only comes close.
- **Very many dials stand in groups in there**, as on the front of a synthesizer (`groups` in
  `src/core/cards/audio.synth.ts`). On the card are the few a hand goes to first, and under them the tops
  of the next ones, cut off by its edge: a press on those leads in. No card shows a list of numbers.
- **Another instrument is chosen in there, by its picture.** A press on the name brings the card close,
  and small pictures of all it could be take the place of the dials (`CoreVoicePicker.tsx`). One that is
  pressed says how it sounds with a short note (`src/core/tryOut.ts`), which is not kept in the timeline;
  while the song plays or a key is held, that is what it is heard by. The pictures stay until the name
  is pressed again, with `Escape`, or with the way out.
- **It never makes you wait.** The level you go to is live at once: only the one you leave is a
  still picture (`[data-ghost]`, `inert`). Turning round half way takes the speed along. A pinch
  holds the way in the hand, and let go early it falls back.
- **The paper does not run out.** Between the dots new ones appear as you go deeper.
- Reduced motion: you are there at once.

## The songs

`src/components/Songs/`: `deskFlight.ts` (the way), `deskLayout.ts` (how they lie), `SongPicture.tsx` (one that
is not open), `throwSheet.ts` (one in the hand), `Songs.tsx`. `src/core/sheetLook.ts` reads what a picture shows.

There are no menus. One step further out than the top of a song lie all the songs, as sheets on the same paper:
`Q` at the top, a press on the name of the app, or a pinch out until the song is small.

- **The open song is there itself**, not a picture of it: the canvas, the timeline and the pill are made as small
  as their sheet, and it plays on. `Space` works there too.
- **The others show what is in them**, drawn from their files: their cards where they stand with their cables, and
  the clips on their tracks. A sheet has the shape of the window, so what you fly into is what you find.
- **Going in is one zoom into a sheet**, with a press, `E` or `Enter`, or a pinch into it; back into the open one
  with `Escape`. A page opens another song with a reload: the picture that filled the window stays until the
  song's own canvas is drawn (`nextPage.ts`). One that does not open says why, and you are back among them.
  In the app a song of the set comes on its line: the table stays until then, and another press calls it off.
- **At the foot lies what a new one begins from**: an empty one and the starter sets, and on the desktop a folder
  of your own. None of it asks anything first, and what plays is not cut: it rings out.
- **The open song's name is changed where it stands**, and beside it are its export and a copy.
- **A song is thrown off the table**: pull its sheet and let go in a flick, or over the edge of the window; `Delete`
  and the bin beside its name do the same. Let go with a still hand it lies back. Nothing asks first: its place
  stays, empty, for as long as you are here, and a press on it or `Ctrl+Z` brings the song back; later
  "Bring back" and its name in the field do. In the page a thrown song is kept for 30 days
  ([browser-core.md](browser-core.md)). On the desktop only its sheet goes (`src/core/putAway.ts`): the folder is
  yours and stays, and opening it puts the song on the table again.
  Songs on a drive that is not plugged in are not on the table, and are there again with it.
- **The set lies on this table** (`setCables.ts`, `glide.ts`): the songs played one after another come first, in
  their order, with a cable from each to the next. Carry a sheet beside another one and they are a set; carry it
  beside one of the set and it comes in there, or changes its place. The place is free, and the others have made
  room, before the hand lets go. Shake a sheet and it is out. `Alt` and an arrow do the same, and so does the
  button left of the name. While a song that was pressed waits for its line, the edge of its sheet fills up, and the
  cable to it when it is the next. The top bar names the song that plays, whose name leads
  back here, and the next one (`src/components/Shell/SetList.tsx`,
  [live.md](../core/docs/live.md)).
- **A new song that was only looked at is gone once you leave it** (the page): it was never changed, named, played
  in or put in the set.
- What the menus held besides is a word in the field: "Save a copy", "Empty the canvas", "Bring in an old project",
  "Ghost mode", "Pause loopers", "Find missing samples" while there are any.
- An engine behind a door serves the one patch it was started on: there the name leads nowhere.

## The words of a song

`E` on a card of words (`text.lyrics`) shows them as large as the screen (`src/components/Words`), to
sing from with both hands full. The line that is sung is lit, the next ones stand below it, and
`[Chorus]` or `[capo 2]` on a line of its own is a note to whoever reads.

- **Tap along.** Press it, and the song plays. `Enter`, a click anywhere or a pad starts the next line
  (`src/core/wordsOpen.ts`), on the beat meant, for a hand is a little late. It is done with the last
  line, `Escape` or Stop, and is one step of undo. Words that come again are written out first
  (`src/song/words.ts`).
- **Chords.** `[G]` or `[quietly]` in a line stands above the letter it is written before, and `line`
  leaves it out. Words pasted with their chords on a line above them, or as a ChordPro file, take them
  in by themselves (`withChordsIn`).
- **While the song stands** a line that is pressed is where it goes on from, and the arrows go from
  line to line. While it plays nothing but Tap along changes anything, so no slip on a stage can.
- **In a set** the words stay open in the next song that has some (`src/core/wordsStay.ts`).

## The dock

`src/components/Dock/`, `src/motion/spring.ts`, `src/store/uiViewStore.ts`.

- **One spring moves it.** Its height, the canvas behind it and the pill read
  one value, so they move as one thing. It can be caught in the air.
- **The edge is the handle.** Drag it to size the dock, throw it to open or shut it, press it to
  toggle. Pulled past its limits it stretches and comes back.
- **Shut, it is the song drawn small**, with the playhead running through it.
- **`Tab` opens and closes it, every time**, from the canvas, a card, a clip or a button that was
  just clicked. `Shift+Tab` starts walking the controls; from then `Tab` walks forward too,
  until a press of the pointer or `Escape` (`src/keymap/arbiter.ts`). Inside a dialog or a menu
  `Tab` is the browser's.
- **Whose keys answer** is `surface`: where the hands were last. Opening the dock puts them in
  the timeline, closing it puts them on the canvas, a press on either moves them there. The keys
  about the song itself, such as `L` for its loop, answer from the canvas too, with the
  dock open or away: the loop, the metronome, and the way to the start and the end.
- **The empty timeline** is already the timeline, a low strip with the instrument's lane that grows
  once there is a song ([timeline.md](timeline.md)).
- **What floats rides on its edge**: the transport, the Ask button and short messages. With the dock
  all the way up the first two are in the top bar, and a message stands at the foot of the song.
  None of them lies on a track (`e2e/core-corners.spec.ts`).
- **A shut dock is `hidden` and `inert`**, so it never holds the tab order.
- Going inside a clip raises a low dock, and going out gives the height back.
- Reduced motion: it arrives at once.

## The hand on the canvas

`src/components/Ring/` (the ring and its aim), `cardTools.tsx`, `canvasVerbs.ts`. There is no
right-click menu. Clips and notes have the same ring, with tools of their own
([timeline.md](timeline.md#the-right-button)).

- **On a card, the right button opens a ring around the hand.** Hold and flick: the tool that
  lies that way is done as the button comes up. Press and let go: the ring stays, and any press
  in a tool's direction does it. It lies on the canvas then and goes where that goes, and a
  keyboard that is on keeps playing.
- **A way never changes.** Up asks about the card, right makes another, down removes it, left
  pulls its cables out. What only some cards have lies between those: its inside or a plugin's
  window up and to the right, grouping up and to the left, learning a control down and to the
  right. A tool that would do nothing is not there; the others do not move.
- **Only the direction counts**, so a flick can be learnt and done unseen.
- **The card shows it first**: it pales before it is removed, and the second one lies where it
  will be.
- **A hand that goes on past the ring moves the canvas**, as it does from the paper.
- **The menu key** opens it on the chosen card; the arrows go to the tool that lies that way.
- **On the paper, the right button or a double click asks there**: the field opens under the hand with
  [the shelf](#the-shelf) in it.
- **On a touch screen** (`touch.ts`) one finger moves the paper, a card or a cable, two move and zoom, and a finger
  that stays is the right button. On the timeline two fingers zoom time (`pinch.ts`). Keys, pads and dials keep the fingers that land on them.
- The same verbs are found by name in that field, and by voice. Words that only point at something may stay in: "mute the
  drums", "delete this", "quantize selected notes".
- So is what a hand does to the song all the time (`src/components/Ask/songCommands.ts`): "undo",
  "play", "from the top", "rewind", "metronome off", "90 bpm", "faster", "a bit slower", "half time", "3/4", "mute drums", "drums out",
  "bass up", "piano up 2", "reverb off", "keyboard on", "pan drums left",
  "solo bass", "marker", "bar 9", "next bar", "go to the end", "zoom in", "import", "full screen", "dark", "piano roll", "hide timeline", "deselect". Tracks that are chosen answer to "duplicate track", "group tracks", "automation" and "rename track". What is chosen on the timeline answers to "duplicate", "remove", "split", "quantize",
  "mute", "fade in" and "fade out", a chosen card to "rename". With nothing chosen "repeat" puts the whole song once more
  behind itself, from the next bar line on. "Swing" makes every second eighth of the
  notes late, or every second sixteenth where they are played; "quantize" makes them straight again. "humanize" plays them
  as a hand does, a little beside the beat and not all as hard; asked again, looser.
- "A minor" says what key the song is in. "Change key to d minor" moves its tunes there, the shorter way, never its drums; a
  song in major is not moved to a minor key, for that is another tune. The key goes along with "octave up" and "semitone up".
- "Mute everything" mutes the speakers, "unmute everything" lets them and every track be heard, and "master volume" brings the
  speaker close. "Clear everything" begins a new project: the one before is kept.
- In a set, a track and a part of the song answer too: "only drums" (and no other), "drums off", "drums on", "unmute
  everything"; "chorus", "next section", "loop the chorus", "double the verse", "remove chorus". Of two parts with one
  name it is the one being played, else the next. While the song plays it goes there in time (`src/song/goTo.ts`).
- A card answers to its name (`cardCommands.ts`): "remove piano", "open drums" or "go to drums", "mute mic", "record drums". "Record looper",
  "stop looper", "play looper" and "clear looper" are its own buttons, "stop recording" ends its take too (`src/core/takePress.ts`), and the take of the whole set only when nothing else records. Of two
  with one name the chosen one is meant, else the last that was added. The name alone adds another. Two names do it to
  both: "reverb on drums", "replace synth with piano", "connect synth to looper". "New track" opens
  the shelf with what can play on one, and the track comes with what is taken
  ([timeline.md](timeline.md#track-headers-lanes-and-time)).
- A dial is turned by what is wanted (`dialCommands.ts`): "more reverb", "a bit less delay", "brighter", "make the drums
  darker", "more cutoff on synth". The card that is named or chosen is meant, else the only one that has it.
  "Louder", "turn it down a bit" and "volume up" are the level of the chosen card, else of the speaker; "everything
  louder" is always the speaker. Each time is one step, and one step of undo.
- A complaint is taken as the wish it is (`wishOf` in `commands.ts`): "the drums are too loud" is "drums quieter", "too much
  reverb" is "less reverb", "the piano needs more reverb" is "more reverb on piano", "it's too fast" is "slower".
- And the parts of the app: "library" or "samples", "audio settings", "keyboard shortcuts", "updates", "history",
  "versions" or "go back", "rename project", "save a copy", "what can I do" for the help.
- One slip of the finger still finds a name: "revreb", "distorsion".
  It is done at once, and no AI is asked.
- **A copy of a card is heard** (`Ctrl+D`, or "duplicate"): it stands under the first, hears what that
  hears and goes where that goes. One of an effect goes behind its own (`copyBehind`, `heardToo`).
- **The chosen cards become one** (`Ctrl+G`, or "group"), and a group its cards again (`Ctrl+Shift+G`).
- **What undo or redo brings to the canvas is chosen**, as what was just made is: the next key is about it.
- The projects opened lately and the examples are found there by their names too. In the page there is
  nothing to save, so "save" finds the export.
- Reduced motion: the ring is there at once.

## The library

`src/components/Library/` (the shelf; `shelf.ts` is what stands on it and what narrows it),
`src/core/coreLibrary.ts` (the project's sounds), `src/store/folderStore.ts` and `src/folders/` (the person's own
folders), `src/core/audition.ts` (hearing a sound).

A shelf of the sounds the project keeps and of those in the person's own folders, as one list, at the right edge
between the top bar and the dock, never over the dock. `Ctrl+B` or the folder in the top bar opens it; `Escape`, its × or the
same key closes it.

- **It is picked by ear.** A press on a sound plays it, a second one stops it, `Up` and `Down` walk along and
  play each. A press along the wave of a long one starts there. The page plays it by itself, as loud as the
  speaker is set: the patch, its undo and what plays are not touched. `Space` stays the song's Play, and the
  letters stay notes.
- **`Enter`, a double press or a drag puts it to use**: a card of its own, wired to be heard, or into the sample,
  the sampler, the pad or the track it is let go on. The drum kit makes its own sounds and takes none. A folder's
  sound goes the way of a file let go there (`droppedFiles.ts`), and only then is it copied into the project: a set
  does not depend on a disk that was unplugged. It still stands on the shelf once. A song keeps its file as it was made
  and goes on a player; where only a sample is played, a WAV of it is kept beside it.
- **Several are chosen** with `Ctrl` or `Shift` and a press, `Shift` with the arrows, or `Ctrl+A`, and are used,
  dragged and tagged together.
- **What is said of the chosen sounds stands under the list, in one field**: `Kick #drums` for one, the tags for
  several. `F2` goes there.
- **What makes the list shorter stands over it**: the folders, and the tags that fit what is shown, most used
  first. Each press narrows it further, the same press widens it. The field finds names, artists, tags and folders;
  `120-126` finds those tempos. The bookmark in it keeps a search, which then stands before the tags.
- **What a speaker just played is taken off its card's strip** (`src/core/keepHeard.ts`), which unfolds at the first
  sound: a press puts the last bars on
  the canvas as a loop, a drag puts them on the shelf, a folder or a pad. `Alt+1`, `2`, `4` and `8` keep bars, `Alt+P`
  the last phrase on the next empty pad; so does a trigger wired into the speaker's `keep`, from a pad or a pedal.
  Played by hand, a loop comes in on the next bar at once. While something plays by itself it would sound twice, so it
  stands ready, and its button brings it in.
- **Bars are kept where none were counted too.** After something was played by hand with nothing running, `Alt+2` finds
  its beat (`roundByHand` in `src/song/loopInk.ts`), keeps the last two bars of it, or as many as there are, and begins the
  set with them: the song takes that tempo. Where no beat is found, the last phrase goes round by itself.
- **`Delete` takes a sound of the project off the shelf**, not out of the project; undo brings it back. One that is
  in use says where and stays. A file in a folder is never deleted.
- **Files or a zip let go anywhere on it are kept** in the project, and `+` chooses files.

### Free songs

`src/songs/`; the add-on `songs` (`core/addons/songs/addon.oj`).

- **The same field finds songs that artists give away**, and they stand under the person's own. Until the add-on is on,
  a search ends with `Find free songs`, and nothing typed leaves the computer. From then on it is asked as one types;
  words with a `#tag` or a tempo are only about the person's own sounds.
- **A press plays one from the web.** The arrow on its row keeps it; so does putting it to use. Its best file (24-bit or
  lossless where there is one) goes into the folder `Songs`: `OpenJammer/Songs` among the person's music on the desktop,
  the browser's own files in a page. That is a folder like any other, there for every project and without the internet.
- **Its row says what the artist does not allow**: `No paid shows` (NC), `No remixes` (ND). What may be played anywhere
  comes first. Chosen, a line under the list says whom to credit, and leads to the licence and the song's page. The licence
  and that page are written into the file (`tagSong.ts`), in the fields other programs read. This tells, and locks
  nothing. Of the person's own files nothing is asked or said.
- **Where they come from** (`archive.ts`): the Internet Archive, and in it only the netlabels, which give away their own
  releases. Its [terms](https://archive.org/about/terms) let a person use what has a Creative Commons licence by that
  licence. What anybody may upload there is left out, and so are sets longer than 20 minutes. Another place is another
  `SongSource`, if it lets an app search and keep: Jamendo's terms forbid keeping songs offline, the Free Music Archive
  has no door for programs, and Freesound asks for a key.

### Lists of songs

A playlist or a set list names songs and holds none (`src/songs/lists.ts`, kept by `src/store/listStore.ts`). Let go on
the shelf or the canvas, chosen with +, or pasted onto the shelf as lines of `Artist - Title`, it stands among the tags.
Pressed, it shows its songs in their order: those that are here, and those that are not, with the shops that sell them
(`src/songs/shops.ts`: the artist's own shop first where `placesOf` is sure of it, then the shops' own searches). `not
here` leaves only these. A file that comes into a folder takes its place in the list by itself.

- **Read are** M3U, PLS, XSPF, tables as services and DJ programs write them (CSV, or with tabs), and plain lines.
- **A person's own export of YouTube Music** (Google Takeout, the zip or its files, in any language) gives lists only:
  the songs heard most, the library, and the playlists. These say no names, only ids: a song is named by the history or
  the library, and the ones neither names are counted in a message.
- **A song is the same** (`src/songs/sameSong.ts`) when its title and one of its artists are, however they are written.
  A remaster, a radio edit or an extended mix is the same song, a remix or a live take is another. The name of its file
  counts too, where the list says it.

### A record becomes songs

`src/side/`, and `SideSplit.tsx` beside the canvas. A long take of the Recorder says `Split into songs`, and so do long
WAVs chosen on the shelf, in the order they stand there. A side that filled several takes is one side again.

- **Its songs begin where its pauses are** (`pauses.ts`), told from the groove's own noise, without its clicks and rumble.
- **Artist and album name them** (`sleeves.ts`, [MusicBrainz](https://musicbrainz.org), no account). How long the songs of
  each side are says which side this is, and finds the songs that run into each other.
- **By hand**: a line is dragged to where a song begins and heard from there, a double press on the wave makes one,
  `Delete` takes one away. The speaker beside a song plays it, and pressed again it is quiet. `Ctrl+Z` in the panel is
  the step before of the side, not of the canvas. Closed and opened again, a side is as it was left, until the app is
  closed.
- **Kept, each song is a file in the folder `Songs`** with its title, artist, album and number: 24 bits, as loud as it was
  recorded, without the groove after it. The take stays.

### The artists played most

The heart in the library shows whom a person really plays, and where each of them takes money themselves
(`src/components/Artists`). Openjammer sees nothing of what is paid and takes no part of it: it opens the page.

- **Counted is what is heard** (`src/artists/countPlays.ts`): a song in a Player that reaches a speaker, on a Decks while
  its row is heard, and a song listened to in the library; not the song's own clips on the timeline. It is kept by month
  in this browser or app (`src/artists/plays.ts`) and sent nowhere. Who made a song is what its file says, else its name.
- **A page is never guessed** (`src/artists/places.ts`): it would send money to the wrong person. MusicBrainz is asked by
  name and titles, once the view is open. An artist is known only when a song that was heard stands there under that name
  and under nobody else's of the same name. Shown are Bandcamp, pages to give on, a home page and a shop on it; never a
  record shop. Where nothing is known, + takes the page a person pastes, and theirs always comes first.
- **An amount** that is typed is shared by the time played (`src/artists/ranking.ts`), among ten at most.
- **What was heard elsewhere** stands apart: each list that says how often is a tag of its own.

### The person's own folders

The folder button adds one, and so does a folder let go on the shelf. Its files are listed, not copied. The names of
the folders in it are tags by themselves (lower case, and no numbers alone). Pressed, a folder shows a − that takes it
off the shelf; what was said of its sounds is there again when it comes back.

- **One interface, three ways to read** (`folders/folderSource.ts`): a kept handle in Chrome and Edge, the desktop
  app's own commands (`src-tauri/src/folders.rs`), and the files a person hands over in Firefox and Safari.
- **It is listed at once in the next visit**, from IndexedDB, also while its disk is away, and looked through again in
  the background: when the shelf opens, and when the window comes back after a minute. Where the browser asks again,
  the first press on a sound does that and then plays it. Firefox and Safari keep no folder: it is chosen once more.
- **A folder is watched** once it was listed (`watch` in `folderSource.ts`: the system tells the desktop app,
  `src-tauri/src/folder_watch.rs`; `FileSystemObserver` tells Chrome and Edge). A file that comes into it, from
  whichever program, is on the shelf about a second after it is there whole, and is listened to at once. A long copy is
  listed every five seconds. Nobody asks where a file came from.
- **Tempo and key** are what the file says, in any of the usual ways to write a key (`core/songKeys.ts`), else what is
  found by listening, as a player does (`core/oj-player`): one song at a time, those in sight first. A folder that is
  added is listened to as its songs come into sight. `120-126` finds a tempo, `Am` or `8A` a key. A song in no clear
  key says none.
- **Name and tags belong to the folder and the path.** A file that was moved within its folder keeps them when one file
  alone has its name and size.
- **Length, title and artist** come from the head of the file (`core/soundFiles.ts`: WAV, AIFF, MP3, FLAC, Ogg
  and MP4), read in small parts after the list is there.
- **A wave is drawn once** (`folders/waves.ts`), one at a time and only for a row that rests in sight or is heard, and
  kept. A file over 256 MiB, the most a project keeps of one, has none.
- **A sound of the project is kept in a folder** by letting it go on that folder: with the name it has on the
  shelf, never over another file. The browser asks for leave to write only then. Firefox and Safari cannot.
- **A card that takes a sound opens this shelf** and has no list of its own. A sampler, a sample or a slicer without a
  sound is one dashed place with a plus and nothing else, a cable's end apart (`core/emptyCard.ts`): the plus opens the
  shelf, a file added there goes into the card, and once something was heard the place shows its wave, which a press
  keeps. The place shows that it waits (`waits` in `core/coreLibraryPanel.ts`), and the chosen row has an arrow into it;
  `Enter` and a double click do the same. The canvas moves so that the card is in sight beside the shelf. A shelf that
  was opened for the card closes again.

## Beside the canvas

The library, the settings and Share stand beside the canvas (`src/components/Beside/`), one at a time, under the top bar and
above the dock. Nothing behind them is dimmed or blocked: the music goes on, and what is changed is seen and heard at
once. New cards and messages keep clear of them. `Escape` closes them, and the keys go back to where they were.

**The settings** (`src/components/Settings/`) are one column without tabs: two lit rooms, the assistant, the sound, a keyboard,
the version. `settingsOpen.ts` opens them, at a part when one is asked for by its name ("audio settings").

- **Every setting is in the search window too** (`settings.ts`, `Ask/SettingControl.tsx`), with its control in its row:
  Enter flips a switch or opens the options, which typing narrows down, and the arrows turn a level. "dark mode" flips it
  at once. A setting is written down once, there, and new ones come with it. Only what takes a page of its own opens the
  panel: installing Rust, going back a version, signing in.
- **There is no choice of latency.** It finds itself (`useCoreLatency.ts`): the shortest first, longer only for a card
  that keeps dropping out, and a day later the shortest again.
- **The assistant opens under its own row**, with every model its program lists (`src/ai/assistant/models.ts`).
- **Going dark or light spreads from the place it was pressed** (`changeTheme.ts`), at once with reduced motion.
- **The shortcuts are the computer's keyboard, drawn** (`KeyboardPicture.tsx`). Keys that do something stand up from it.
  Hold `Ctrl`, `Alt` or `Shift`, on it or for real, and others do. Point at one and the field under it says what it does;
  press it and its shortcuts stand below, each with a keycap that takes other keys. The field finds the rest by name.
- **A shortcut is pulled from key to key.** What the key does comes off it, with its name, and goes onto the key where it
  is let go, with `Ctrl`, `Alt` or `Shift` held there if one likes. Whatever was there gets the key that became free
  (`setBinding`), and flies over to it (`keyFlight.ts`). Nothing asks first: `Ctrl+Z` in there takes it back, a reset of
  all of them too. `Escape` always leads out, so it stays where it is, and so do the letters that lay down notes.
- **A warning is said while it matters**: that another output pauses the sound shows on screen while the song plays, and
  in the hint of the row always.

## The top corners

`src/components/Shell/Topbar.tsx`. No band; the canvas runs underneath and takes the pointer
between the controls. **Left:** the name of the app, which steps back to
[all the songs](#the-songs), and the way out of a node when inside one. **Right:** settings, undo, redo and the
clock of the [history](history.md) once there is something to take back, and anything that is wrong. The project,
the library, sharing and "?" (the Explain mode) come when a hand comes near (`.oj-topbar__near`), and stay for a
finger.

**Explain shows it on the thing itself.** While "?" is open, a hand plays what can be done with
the thing under the pointer, on that thing, over and over: it pulls the cable to the card that
would take it, turns the dial, carries the card, opens room in the song (`src/components/Show`).
It rests as soon as the person's own hand does something, and no press reaches it. `shown.ts` finds
the gesture from what is on the screen, so a new thing to pull gets one row there, a name in
`src/hints.ts`, and a line in `e2e/core-shown.spec.ts`, which does what the hand shows with the
mouse and sees it happen. A slider needs nothing but its true `aria-orientation`. The card in the
corner has only the few words to it; "Shortcuts" opens the drawn keyboard in the settings.

**Somebody new sees the hand without asking**, once for each of three steps (`firstSteps.ts`): the
number that switches the keys on, then, after they played something, that a card can be gone into,
then where more things come from. It comes when they did nothing for 4.5 seconds, does the thing
twice, and is gone at the first press, key or note. It never comes while the song plays or something
is open, never for what they did already, and never to anybody whose first canvas is a project of
their own. No words, and nothing to press away.

The topbar and the pill release focus after a pointer activation and keep it after a keyboard one
(`chromeFocus.ts`, by `event.detail`), so a click on chrome never keeps the keys from the music.

---

## Ports: named, reachable, and typed at rest

- **Every socket says what it is.** `Port` renders `role="button"` with an `aria-label` and
  the same words as a `title`, built from its type, its direction and the name its row
  prints beside it: *"Audio out — drag to connect, or press Enter"*, *"Control in — Level —
  drag to connect, or press Enter"*. `PortRow` forwards its label, so all fourteen
  faceplates get it without a prop threaded through any of them. A caller that knows better
  still wins — a gated port keeps its own "why this is inert" title.
- **The target is bigger than the drawing.** The well stays 18px, because that is the size a
  socket should read at; a concentric invisible ≥24px pad carries the pointer
  (`--oj-port-hit`). Nothing scales on hover: the thing you are aiming at never moves. The
  two places where the drawn size *is* the target — a `KeyTile`'s embedded socket, where the
  tile is the playable surface, and the MiniLab panel's dense control sockets — opt out by
  name.
- **The legend reads before the cable exists.** An idle socket is tinted with its own type
  at reduced chroma and goes full strength once something is plugged in. The previous rule
  ("an idle socket carries nothing, so it reads as nothing") confused the signal with the
  socket: what a port *may* carry is stamped on the connector, and it is exactly what the
  player needs while deciding where to drag.
- **One roving tab stop per card, not one per port.** `Tab` walks cards; `Arrow` keys walk
  that card's sockets. The notes of a clip already learned this — its notes used to be 128 stops
  and are now one — and that is the failure mode a naive "make it all tabbable" fix would
  have reproduced on the canvas. The stop is written straight to the DOM by `NodeCanvas`
  (one `MutationObserver`), because twenty-three faceplates render their own ports and the
  rule belongs in one place.
- **`Enter` arms, `Enter` lands, `Escape` drops.** A focused socket takes `Enter` to pick up
  a cable (the socket paints armed — the focus ring plus a filled core, the same picture the
  pointer path draws), `Tab`/arrows move to another card's socket, and `Enter` there
  completes. An incompatible target is refused *out loud* in the polite live region ("Two
  outputs cannot connect. Reach for an input.") rather than silently. Arming and landing
  dispatch the same pointer events the card already handles, so the keyboard route **is** the
  pointer route — ghost ports, instrument auto-expansion and the pending reconnect all behave
  identically, and `addConnection` is reached down exactly one path. An earlier keyboard
  route into `startConnecting` failed on `button === 0`; this one does not have that problem.

One thing deliberately stays out of the tab order: a `KeyTile`'s socket. There the *tile* is
the control and it names itself; a socket claiming `role="button"` inside it would nest one
control in another and fold its label into the key's own name.

**The cable grammar, in one line each (U5).** An **output** is a fan-out point with no
cardinality, so grabbing a connected output starts a **new** cable and every cable already
leaving it stays — one voice can feed the speaker and the looper at once. An **input** is
where a cable is taken in hand, so grabbing a connected input **picks its cable up** (of several,
the one under the pointer; by keyboard, the last one plugged in): drop it on another
input, or anywhere on another card, and the cable's destination moves (announced "Moved cable from X to Y", one `Ctrl+Z`);
drop it on an output and the cable's *source* changes instead. Dropping onto an occupied
input adds up where it takes sound or notes, and replaces what was there where it takes a value
or a picture ([bundled-cables.md](bundled-cables.md)) — a settled cable's 14px hit path goes inert for the duration of a drag,
so the drop always lands on the port underneath rather than on the wire drawn over it. A card
cannot be wired to itself, on either route: the executor compiles an acyclic schedule, so the
rule lives in `addConnection` where both the pointer and the keyboard read it.

**A cable can be let go anywhere on a card.** It goes into the socket that fits what it carries, and
that is seen before: the end of the cable jumps into it and its ring is drawn strong. A socket under
the pointer that takes it comes first, and a dial under it that speaks what it carries. Else it is a free one before one that is taken, then the one of
the same name, one the card shows, a dial for how much before one that chooses, and the first
(`fitIn` in `src/core/cables.ts`). Pulled from an input, it finds the output in the same way. Notes set
a dial only when they are let go on its very socket. Where nothing fits, the card's edge flashes and
the cable springs back. The hover, the pointer and the keyboard all ask `Nodes/landing.ts`.

A cable that is picked up hangs from its output in the hand. Let go on open paper, away from its
socket, it is out: its loose end runs back into the output, and one `Ctrl+Z` plugs it in again. A
miss takes nothing out: let go near its socket or on a card, it swings back to where it was.

**Two cards brought together join.** Carry a card to the side of another that it has something
for, and both lean in while a cable reaches across; let go while it touches and they are
wired. The move and the cables are one `Ctrl+Z`. Only a card that still waits for a cable on
that side leans, so moving a wired patch around joins nothing. What goes where is `joinOf`
(`src/core/cables.ts`): sound, notes and pictures, and with notes the bend and the pedal of the
same name. Never another number, because that is somebody's dial.

**An effect is shaken out of its cable, and laid on another.** Carry one and turn round three times
with real strokes (`Canvas/shake.ts`): it comes loose, and the cable closes behind it, so what is held
sounds on. What turns its dials stays with it. Carried over a cable, that parts and is seen to run
through the card; let go, it is in there. The one that fits is the nearest under the card's middle: sound
for an effect on sound, notes for a chord or an arpeggio. Only an effect with neither end in a cable goes
into one, and one that was shaken out goes nowhere until it was carried a bit away. Where the two cards
stand too close they make room (`roomOnCable`). The move and all of the cables are one `Ctrl+Z`
(`Canvas/intoCable.ts`, `core/takeOut.ts`).

**One keyboard plays the whole song.** Its cable goes to the instrument in hand: the one just added,
or chosen by its card, its track or a clip of it (`src/core/keyboardInHand.ts`). A lane that has no
track yet stands for its card. So each part is
played alone and kept in its own lane, and what was played before stays with its instrument. Undo
passes over that move, and where it takes the instrument in hand away, the keyboard goes on to the last one that stays.
The knobs and faders the app gave a controller go along with its keys, to the loudness and the dials
of the instrument in hand, and what they leave stays as the hand had it. A knob somebody gave to a
dial by hand stays on that dial, whatever the keys play. A layer, a split, a cable pulled out or a second keyboard is somebody's own
patch, and stays; so does the keyboard while a take is recorded.

**One keyboard plays two sounds, by name** (`src/core/sharedKeys.ts`, `src/components/Ask/keysCommands.ts`). "Layer strings" puts
strings under what the keys play, "split keyboard" a bass under the left hand, "piano left hand" or "split bass and
piano" what is named, "split at c3" where it is said, and "unsplit" makes it one sound again. "Piano octave up" moves
one of them. It is no mode: the cables and the two Key range cards are those a hand would lay, to be turned and pulled
apart. What sounds at once is chosen from the cards that are there, and comes along where it is not. An instrument that
something else plays, a sequencer or an arpeggiator, is left alone. Each hand has a lane of its own, whose track stands
behind its card and holds only what that hand played ([timeline.md](timeline.md)).

"Next sound" and "previous sound" go through the instruments with the card that is chosen, else with the one the keys
play. The arrows on its picture do the same, and each takes a pad: hold it and hit one. By a pad the new sound comes
without a note to hear it by, for a room would hear that too. "Different drums" or "change the bass" takes the
next of its sort. The card keeps its place, its cables and its track. A plugin that lists its sounds goes through
those, with arrows at the foot of its card, on a pad and as "next preset"; one it has not loaded yet counts as passed.

**The letters stand on what they strike.** Drums and pads need no piano. While the keys of the
computer play only such a card, a column of letters is one drum, the kick first, and each drum wears
its letter (`src/core/keysOnDrums.ts`). The three rows strike the same drums, so two fingers can roll.
A controller stays with what it plays when a card of drums is added or chosen, because its keys go on
with the tune while a hand is on the drums; choosing the drums' track sends it there.

**An instrument and its track go together.** Taken off the canvas, an instrument takes along the
track that plays only it, and the keyboard goes to the instrument that came in last of those that
stay. One `Ctrl+Z` brings all of it back.

**What is added plays.** An effect goes behind the card that is chosen, else before the speaker;
an instrument takes the keyboard and goes to the speaker beside what is there, or into the looper that
loops an instrument already, so that what is played next is laid over the loop. A sequencer plays
the instrument with a small pattern once Play is pressed, an arpeggiator goes between the keyboard
and the instrument, and a recorder hears all that the speaker does, with no cable, also what comes
later ("record my set" adds one and begins; behind a chosen card it hears that card)
(`src/core/playsAtOnce.ts`). A press on a take plays it, Space ends it, and the button beside it saves
it as a WAV (`Nodes/TakeRow.tsx`); "play the recording" and "save the recording" mean the newest.
"Cue" sends the chosen card to the Headphones card, taken before its fader, and once more takes it off
(`src/core/cue.ts`). A song's card has a button for it once there are headphones: the song is heard
there at once and in time, while the one for the room stands at its start, and when that comes in the
headphones let go of it. The Headphones card plays only on an output of its own and says "Silent" until it has one:
only an output that is called headphones is taken by itself, for any other may be the room's. The first sound on a canvas somebody emptied brings a speaker, a keyboard
plays the instrument nothing plays yet, and the first speaker hears what is there: they join in whatever
order they come. The card and its cables are one `Ctrl+Z`. Where two answers are
possible it stays loose, and so does a tone, because it would sound by itself, and a microphone,
because it would howl. A looper added behind such a microphone does go to the speaker, but only with
what it recorded (`dry=0`): the voice as it is sung stays out. An input
that was given another name, a guitar, is heard as it is played. Record on a looper or a recorder opens
the microphone it takes in, unless that would come out of the speaker (`src/core/coreInput.ts`).

**Hearing yourself** is asked for: by "hear myself" in the field, or by the button on the opened card of
a microphone nobody hears. It leads the end of its chain to the speaker, and opens what held it back, a
mute or a looper that gives only its loop (`src/core/hearYourself.ts`). "Guitar input" adds the same
input as a card called Guitar. It is heard at once, except where the input may take in the room: a
built-in microphone, or one the computer only calls its default.

**A cable goes around the cards before it.** It runs through the gap between two of them, or past the
outermost, and several in one gap lie side by side (`cableWays.ts`). So each is seen from socket to
socket, however many cards there are. A card that is let go on a cable makes it swing aside, and one
that has nothing before it hangs. One that has to go back, to a card further left or under its own,
leaves to the right and comes in from the left all the same, in a loop with round corners.

**A new card stands in line.** It takes the free place nearest to what it is wired to, and rather goes
a little further to stand in a row or a column that is there (`freePlace`). It rather goes a little out of sight,
where the canvas steps back to show it, than far from its own or to where the sound would go back to the left. Where one more row would
push the canvas further away than one more column does, it begins a column, and what it feeds moves on
to the right (`nextColumn`). So eight instruments are not one long column that is seen from far away.

**From far away a card says its name louder.** As on a map, the names grow while the cards get smaller,
in steps (`farness.ts`), and the cables get wider with them. No card changes its size, so nothing
moves. What could not be read any more, the names of the dials, goes.

**From further away it is a tile** (`FarCards.tsx`, below a zoom of 0.22): the picture of what it is, in the
colour of its lane, and its name: above it, or else below or beside it, wherever that lies on nothing else
and under no cable. Those with a lane come first, then those that make a sound (`farNames.ts`). The one pointed at always says its name, and its picture moves. Any part of it is its
handle, and pressed the canvas flies to it. The card itself is still there, only not seen, so a cable
finds it. A device drawn by hand, a picture and a video are seen as they are.

**The cards turn one after the other** (`turnCards.ts`), a few with each frame and those nearest to the hand
first: louder names, tiles, and back. All at once would be a picture that stands still while a hand zooms. How a card is seen
stands on it (`data-afar`), so a rule for it says `[data-afar='2']` and nothing of the canvas.

**The way from the tiles to a card is one movement** (`flight` in `canvasStore.ts`, `glideTo` in
`showWhole.ts`). The cards that will be in sight at its near end are drawn before it begins, behind their
tiles, and it begins once they are on the screen (`oncePainted`); half way the tiles let them be seen. All
others stay tiles until it ends, and turn where nobody sees it. So nothing that costs time to draw happens
while it moves, and the way back is the same the other way round.

**A cable can be taken anywhere.** Pressed and pulled a few pixels, it comes out of its input as if it
had been taken there; a click only chooses it (then `Delete`). Cables that add up in one input lie
side by side in its socket (`sharedSocket.ts`), so each can be seen and taken on its own. Where
cables lie over each other, the one whose line is nearest to the pointer lights up and is taken
(`nearestCable.ts`).

---

## The transport pill

`packages/oj-ui/src/components/TransportPill` (presentational) driven by
`src/components/Shell/TransportPillHost.tsx` (the wiring). One pill, in the middle just above the
dock's edge, low on the canvas when the dock is shut, and in the top bar when the dock is all the
way up. It shows only what is **true**:

| Part | When | Notes |
|---|---|---|
| Play / Stop | there is something to start or to hold | On the core that is a song, a `ctl.transport`, muted sound, or a patch that goes on by itself (`soundsByItself`). A patch only hands play has nothing to hold. Shows **Stop only once the engine has confirmed it**. Stop goes back to where the playhead was put. |
| `bar.beat` | always, but in a patch that only sounds by itself | Click to type a position. Muted while a transport command is unconfirmed. |
| Loop | the song has a loop | |
| Metronome | there is a song | Its rod swings with the beat that is heard, in a count-in too. Pulled back, it counts one or two bars in: the further it leans, the more. |
| Tempo | with `bar.beat` | Drag `Δx/3` per BPM, `Shift` fine, `Alt` coarse, clamped 20–300, ONE `setTempo` on release. |

**One gesture.** The pill's play button and `Space` make the same call (`toggleTransport`), so they
can never disagree.

**Tap tempo.** `T` in time, four times, and the song has that tempo; each tap after that makes it truer
(`src/song/tapTempo.ts`). The number beats with the hand, so one sees that it is heard.

**All of it.** However large a song is, it can be seen whole, over the timeline and beside an open panel. How far
out the canvas goes comes from its cards, not from a number (`zoomBy.ts`), and every way to zoom goes through there:
the wheel, a pinch, fingers, the keys and words.

**Lost.** `Alt+0` glides to where every card is seen, from wherever the canvas was left (`showAll`), and
pressed again there, back to that place. A
control reached with `Tab` off the screen or under the dock is panned to, card and all (`showFocused`).

**Tidied up.** "Tidy up" gives every card a new place (`placeAll`, `src/utils/blocks.ts`): what a card hears stands
before it, one row under the other, and the rows go on in another column where all of it is then seen larger in this
window. The canvas flies to it. **A card that gets another place, by anything but a hand, glides there**
(`stepAside.ts`): tidied, a step back or forward, the assistant, another page. Twelve or more that go at once let go of
their cables and their names until they are there, and where all were in sight before, all are in sight after.
A step back draws its cards where they belong before the engine has answered (`placesIn` in `coreGraph.ts`).

**Panic.** `Ctrl+.` anywhere, or "panic" in the field, stops the song, holds the loops and lets go of
every key a keyboard says is down (`src/core/stopAllSound.ts`): the cable of a controller that falls
out mid-chord leaves its notes on. It is not an edit, and the next key plays.

**Nothing here goes through React state per frame.** The canvas is moved and zoomed by one style on
`.node-canvas-content`; a cable is drawn again only when it comes into sight or leaves it. The `bar.beat` readout is written straight
onto the DOM from the app's ONE shared animation frame (`Arrangement/sharedAnimationFrame`). A
rolling transport costs zero renders.

**The glyph waits for the engine.** `arrangementStore.isPlaying` is optimistic — it flips
the instant `play()` is called, and when the engine never acknowledges, the 1.5s timeout
raises a `transportError` and leaves `isPlaying` TRUE. The engine answers in the blocks of sound it makes,
so a sound card that takes none holds every answer up: what was asked happens once it goes on, and the
error goes then. A seek while nothing plays shows at once. The pill is the one place a
performer looks to ask *is it running*, so a **Stop** glyph over a frozen playhead is the
worst lie it can tell. It shows **Stop** only when the transport is playing, nothing is
pending a start, and there is no live transport error:

| Store state | Glyph | Readout | A press means |
|---|---|---|---|
| `transportPending: 'play'` — start unconfirmed | Play | `--text-muted` | ask again (Esc stops) |
| `transportError` from a **play** — engine refused or went silent | Play in a warning ring | — | ask again (Esc stops) |
| `transportError` from a **seek/stop** on a rolling song | Stop in a warning ring | — | stop |
| a **record** start, confirmed or not | Stop | — | stop (finishes the take) |
| playing, confirmed | Stop | normal | stop |
| playing, `transportPending: 'seek'` mid-scrub | Stop | `--text-muted` | stop |

Confirmation is one `TransportFrame` away, so on a healthy engine the flip is a frame, not
a delay a hand can feel — and the next confirmed frame clears a transient error by itself.
Stopping is instant in the other direction: `isPlaying` goes false with the gesture.

**And the press agrees with the glyph.** The first two rows are the gap between what was
asked for and what was confirmed (`transportAwaitingEngine` in `arrangementStore`). The
glyph shows Play through them, so the gesture has to MEAN play: it calls `retryTransport`,
which re-issues the start. Asking `isPlaying` here instead is how a button labelled Play
came to *stop* the song (HA-03). The pill and Space read the same predicate — one owner,
so a label and its action cannot drift apart.

**The transport reports on the transport.** A `transportError` shows on the **play button**, the
control a pointer hovers and a keyboard lands on, wherever the player looks:

- a `--warning-ink` ring round the button (`data-transport-fault` on the host);
- the sentence in the button's own hint (`faultReason`) and in its `aria-describedby`;
- a `polite` `role="status"` region that says it once, when the timeline is not there to say it.

**Which command went unanswered decides what is said.** A track with no instrument explains
why nothing SOUNDED, so it is named on a **play or record** timeout only. A seek, a stop or
a loop toggle that goes unacknowledged keeps the engine wording — blaming a track there is a
wrong accusation with a promise attached ("it will play") to a question nobody asked.

**And there is always a way to stop.** While a start is unconfirmed the button says Play and
its press asks again, which would otherwise leave a performer with no gesture that ends a
song the engine may still be sounding. **Esc** is that gesture: in the wedged state only, it
calls `stop()` unconditionally and the pill reads stopped. It is named in the button's
tooltip, because a gesture nothing on screen mentions is a gesture only its author knows.
A seek or stop timeout on a rolling song never enters this state at all — the glyph stays
Stop, so the ordinary gesture still works.

### The meter

`packages/oj-ui/src/components/Meter`: bars whose fill scales from one custom property,
`--oj-meter-signal`, written from the engine's own levels. It stands on a speaker's card.
The value is on a **dB scale** (−60 to 0 dBFS as 0 to 1), because a comfortably loud
held note is about 0.02 RMS, which on a linear bar cannot be told from silence. Above `0.99` it
turns `--accent-danger` and stays so for 1.2 s.
