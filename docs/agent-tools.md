# Agents in Openjammer

An agent works on the same patch as the person, with the same ops, and every
change it makes is one step of the person's own undo. There is no gate to
approve edits: what an agent can do is what a person can do on the canvas, and
Ctrl+Z takes it back. It is an untrusted generator, never a trusted runner.

There are two ways in, and one toolbox behind both.

- **The assistant in the page.** `src/ai/ask/loop.ts` runs it: tap Ctrl+K, say
  what you want about the thing you point at, and go on playing. Several asks
  can be at work at once (`src/store/askStore.ts`); the canvas shows each one
  where it works (`src/components/Ask`). Hold the key, or the pebble in the
  corner, and the two [talk](#talking-to-it) instead. The name of
  a command ("undo", "add reverb") is done at once, without a model.
- **An agent of your own** (Claude Desktop, Claude Code, Codex) that comes in
  from outside. It gets the same tools.

**From a terminal** the same program takes one command and says its answer:
`openjammer-agent look patch`, `openjammer-agent edit - < verse.txt`,
`openjammer-agent listen Chorus only=lead`, and `openjammer-agent help`
(`packages/oj-door/src/cli.ts`). The person is asked about it once, as about any agent.

## The tools

`src/ai/ask/toolbox.ts` is the list, with the words an agent reads;
`src/ai/ask/runTool.ts` carries a call out.

| Tool | What it is for |
| --- | --- |
| `edit` | change the patch and write music on the timeline: lines, taken whole or refused whole |
| `look` | read the patch, the music or some bars of it, all about a line of `edit`, the kinds, one node (with how loud it is), how loud everything is in the mix, or the sound card and whether the letters of the computer play (`keys on` in an `edit` lets them, for somebody who wants to play now) |
| `transport` | play, stop, go to a place, set the tempo, press a button of a card (`looper.record`) and read what it says then; never one whose run costs something |
| `devices` | the MIDI devices plugged in: what each control turns, join controls to dials, draw a device no one has drawn ([devices.md](devices.md)); a drawing is not part of undo |
| `read_song`, `edit_song` | the clips of the timeline, by id and tick ([timeline.md](timeline.md)) |
| `listen` | hear the whole song, some bars, a section, a few tracks, each instrument by itself (`each`), or what comes out now: as sound for a model with ears, else in the words of one of the person's Codex or Antigravity. Either way with where each bar is in it, how loud it is and in which range it lies |
| `export_song` | render the song to a file beside the patch, or as a download when the page runs its own engine |
| `find` | the search of the app (Ctrl+K) in words: instruments, effects, plugin sounds, sound files, settings, actions; `take` does what a press on one would |
| `settings` | read and change the sound card's settings and the theme; not part of undo |
| `addons` | list the add-ons, add or remove one; not part of undo. Whether a file adds what it needs without asking stays the person's to say |
| `write_node` | desktop only: write a new kind of node |

`edit` speaks the engine's own language (`core/README.md`): `node`, `wire`,
`unwire`, `set`, `unset`, `kind`, `del`. The page adds only what a person would
expect (`patchText.ts`): a taken name becomes a free one, a wire into a taken
input adds up with what is there (sound, notes) or takes its place (a value, a
picture), and new nodes find a free place in sight, near what
they are wired to. The engine's refusal goes back to the agent in the engine's
words.

Music is in the same lines (`music.ts`), in bars and beats, and an agent reads
the timeline in the lines that write it:

**An agent can play a set** from in here, with nothing that counts the time outside:

```
at next
clear lead 1 4
notes lead 1 x2 G4 A4 B4 D5
set lead.gain -3
at Chorus
bring drums choir
```

All the music below an `at` waits for that bar, that section or the next bar line, and comes there as one.
Several can wait, each for a place of its own; writing for one again adds to what
waits there (`clear` takes notes out of it again), and `at off` calls all of it off. `look patch` says what waits (`# at bar 17: drums comes in`). To write the next
part when it is time, an agent asks `transport` to `wait` for a bar, for a section or for `next`: it is answered
when the song is there, or after 45 seconds with where the song is, for a call that lasts longer is given up on
the way. Each player of an orchestra is a track of its own, which plays its instrument by itself: no
input for notes on the canvas and no mixers are needed. What is about the whole song (tempo, meter, loop) and
the patch cannot wait and is said above the first `at`. While the song stands, all of it is so at once.

What a person has chosen on the timeline comes with the ask, in words, and one
line works on it: `chosen +12`, `chosen copy 9`, `chosen move 5 !-20`,
`chosen snap 1/4`, `chosen del` (`src/ai/ask/chosen.ts`). It means what was
chosen when they asked, whatever they choose while it works. An agent from
outside reads what is chosen now at the end of `look patch`.

```
track beat -> drums
notes beat 1 x4 kick:1 snare kick snare
tempo 1=96 31=96 33=70
loop 1 4
```

Chords and drums have lines of their own, which go bar by bar (`src/ai/ask/barLines.ts`):

```
chords keys 1 1.5!78 1!66 1.5!72 | Dm9 | Bbmaj7 | F/A C7 | =1
drums beat 1 x4 | kick x--xx--- snare --x---x- hat xoxoxoxo
notes lead 5 A4:0.5 G4:1 A4:0.5 C5:1 D5 | E5:3 -:1 | =5
```

Before the first `|` of `chords` stands the rhythm of every bar; without one the chords are held. Each is played near
the one before it (`voiced` in `src/music/chord.ts`), and `Dm9=F3+A3+C4+E4` says its keys. A grid of `drums` is one bar
in even steps: `x` a hit, `o` a soft one, `X` an accent. Both take the place of what is there, `drums` of the drums it
names alone; `notes` come on top. `=5` is the same as bar 5, in any of the three. Chords over one rhythm are read back
as such a line, by their keys.

The description of `edit` has each line with one example and stays under 4,000 characters, for it goes with every ask
and some agents read no more of it. The rest is in `src/ai/ask/lineHelp.ts`, and an agent asks for it:
`look` at `lines` `of` `share at`.

`tempo 96` alone is one tempo for the whole song; places after it change it on the way, as above for
one that slows down over its last two bars. So does a meter: `meter 1=4/4 9=7/8 10=4/4` has one bar of
seven.

An agent does not hear what it wrote, so the answer to an `edit` says what looks wrong, and nothing of what is
right (`src/ai/ask/wrong.ts`): bars that do not add up where the line has `|` between them
(`lead: bar 3 has 4.5 beats, and the meter 4.`), two tracks a semitone apart for a beat or more, keys the
instrument does not have, and a line that runs on into the next section. None of it is refused, for it may be
meant. A line that is refused shows the shapes that begin with its word.

`key D minor` sets the key of the song, as the person can in the piano roll. An agent reads it with the patch and
reads the notes by their names in it (Bb, not A#), and `bars 13 14 lead -2 steps` moves a tune in it. While none is
set, both go by the key the notes are in. Where a line asks for bars it takes the name of a section too
(`clear lead Verse`, `bars Verse copy Chorus`, `src/ai/ask/sectionBars.ts`), and `beat.hat` is one drum of a track:
`bars 1 8 beat.hat swing 60`.

`look` at `song` reads the music alone, and with `of` narrows it to bars (`5 8`), a section (`Chorus`), specific tracks (`lead, bass` or `lead, bass 5 8` or `lead Chorus`), a compact paginated outline (`summary`, `summary page 2`), or paginated track notes (`page 2`). `look` at `patch` also takes `of` to read a structured `summary [page N]` or search nodes, wires, and matching tracks by word (e.g. `of="reverb"`). On large patches or songs that would otherwise exceed the 24,000-character answer limit, `look patch` and `look song` return the structured summary automatically instead of truncating mid-file (`src/ai/ask/lookSummary.ts`). Notes are read four bars
a line with `|` between the bars, and bars that come again once (`x4`). A track that was played by a hand, or that
`loose` made uneven, is read as it is meant (`src/ai/ask/straight.ts`): on the beat, chords struck together, and as
hard as it mostly is at that place of the bar. A line behind the tracks says which are read so, how far off the beat
they are and how they swing. In the song nothing is made straight: an edit changes the bars it names, and the others
stay as they were played. `read_song` has each note as it is.

`undo` as the first line of an `edit` takes back what the last call of that agent changed
(`src/ai/ask/takeBack.ts`). What the person or another agent did after it stays, and the answer says what that was.

A hand is early as often as late, so a note that begins a little before a bar line (up to a thirty-second) and
sounds on past it belongs to the bar behind the line: `clear` and `bars` take it with that bar.

An effect that several tracks share is one line too: `share room audio.reverb size=0.7 <- lead=0.25 beat=0.1`
makes it on a lane of its own, `share room <- lead=0.4` changes how much goes there, and
`automate room.lead 7=0 8=0.5` lets the song do so. It is the shared lane a person makes with the button in the
corner of the ruler ([timeline.md](timeline.md), "An effect that tracks share").

`record voice 1 from 5` records from bar 5 after a bar of count-in, and with `ready` at the end the person
presses Record. Over bars that are recorded already that makes another take on the same track; the text
numbers the takes and says which is heard, and `take voice 1 2 3` lets the first be heard in bars 2 and 3.

A track plays the `notes` input of the instrument it names. The nodes the
timeline works with (the track itself, its pan and level, the transport) are
backstage: they are not in the text, and a wire of the text goes through them.
So is what adds two cables up in one input ([bundled-cables.md](bundled-cables.md)).
One undo takes back everything an ask changed, in the patch and in the song, however many calls it took. What the
person did meanwhile stays a step of its own (`partsOfDeed` in `historyStore.ts`).

`write_node` writes `kinds/made.<name>/` through the desktop app's one write
command. It names no path and allows nothing: the node plays once the person
presses Allow on it. It is refused in a browser page and while the patch is
linked with another person's.

## Who pays

An account decides who pays and gives the agent no new power
(`src/ai/ask/account.ts`). OpenRouter signs in with one click; a key from
Claude, OpenAI or OpenRouter can be pasted, or the address and model of a
server of your own. The key is held in memory and never written by Openjammer.
A key that has worked is offered to the browser's own password manager, which
asks the person.

A Claude Pro or Max plan may be used in Claude Code and nowhere else, and what a
ChatGPT plan gives is most at home in Codex. So the desktop app runs those.

## Your own Claude Code, Codex, Pi or Antigravity

In the desktop app the field says **Use my Claude Code**, **Use my Codex**,
**Use my Pi** or **Use my Antigravity**, for each that is on the computer. Openjammer starts that program
as it is, signed in as the person is there. It never sees who they are, offers
no sign-in of its own and takes no token (`src-tauri/src/assistant/`,
`src/ai/assistant/`).

| Reach | What it can do |
|---|---|
| **Openjammer only** (at first) | All the tools of this page: the patch, the song, MIDI devices, settings, add-ons, new nodes. Claude Code can look things up on the web too. It has no shell and sees no file. |
| **My computer** | The same, and all that program can do by itself, in a folder the person picks in the system's own dialog. It reads the instructions, skills and servers it finds there. It asks at the pebble before it acts. |
| ... with **Act without asking** | It asks nothing. The system asks once, when it is turned on. |

With **My computer** and no **Act without asking**, a question waits at the pebble until somebody answers it on the
screen. Without a screen, **Openjammer only** is the one that never has to ask.

The folder is where it starts, not a wall: with **Act without asking** it can do
whatever the person can. A folder that is gone gives it nothing.

The shell decides all of this. It keeps the choice in `assistant.json` among the
app's own data, writes every command line itself, and passes on only the lines
an ask needs (`guard.rs`): most of them take orders about their own rights by the
same line their work comes on, and a page must not give those.

| | How it is run | How it gets the tools |
|---|---|---|
| Claude Code | `claude -p` with `stream-json`; `--restricted` or `--permission-mode` | an MCP server on `127.0.0.1`, with a key of its own for each start |
| Codex | `codex app-server`; `isolatedDynamicTools`, or a sandbox and an approval policy | `dynamicTools`, by the line it speaks on |
| Pi | `pi --mode rpc` with an extension of ours, which also makes it ask | the same server |
| Antigravity | `agy acp`; an agent of ours without tools of its own, or a hook that makes it ask, for by itself it writes files without | the same server |

Of Codex and Antigravity the model hears what is said itself. The shell answers
what Antigravity asks about where it is not for the person to say: yes to the
tools of this page and to what only looks, and without a folder no to all else.

**It is one conversation, and it goes on** (`src/ai/assistant/standing.ts`,
`src-tauri/src/assistant/talks.rs`). The program stays up between two asks, so
the next one waits for nothing, and words and calls go to the same one. When the
app or the program was started again, the shell has the program resume the
conversation it had with the same folder and tools: Claude Code and Codex by its
number, Pi from a folder of its own. Antigravity cannot. The page never says
which one to resume, so no page can open another conversation of the person's.
With "My computer" the conversations are among the program's own, and are listed
there too. "New conversation" in the search window begins another.

It does one thing at a time. What is asked meanwhile goes to one beside it, which
is gone afterwards. What was asked, and what came of it, is told to whoever does
not know it (`src/ai/ask/said.ts`): the last twelve stay when the app closes, so
another program, or one that could not resume, knows what "louder" is about.

## One assistant, whatever it runs on

What it learns of the person belongs to Openjammer (`src/ai/memory.ts`), not to
the program or the model, so it stays when they change those. The model keeps a
note with `remember`, a tool only the assistant in the page has; every ask
begins with all of them. It is told to do so as it goes, and is asked once more
after six asks without a note. There is little room, 1,400 letters about the person and
2,200 about how things are done here, so a full memory is made shorter and not
longer. An ask also hears which of the last ones the person took back.

In the desktop app it is `assistant-memory.md` among the app's own data, for the
person to read and change; the panel shows it under **What it knows of you**.
The instant commands of the field ask no model, and know nothing of it.

## Talking to it

Hold the pebble, hold Ctrl+K, or hit a pad: all three begin the same
conversation, and it is always seen at the pebble. The assistant hears the
person until they press it again, answers aloud, and changes the song as they
talk.

- **What is seen** (`src/components/Ask/AskTalk.tsx`): that it listens, what it
  heard, what it is doing and what it answers. Once there was time to read that,
  only the string is left, moving with whoever speaks. `askStore.talk` is the one
  conversation there is, whoever began it.
- **A pad**: hold the pebble and hit the pad, as with any button
  ([devices.md](devices.md)). It is the word `talk` in the `does` of its
  `midi.in`.
- **How loud it is** is the `level` of the card "Assistant" (`audio.talkback`), for a knob like any other: added
  by name it is wired to the speaker, and to the headphones where there are some. Without the card it speaks softly.
- **Its microphone and its voice** (`src/ai/voice/here.ts`) need no card. On a
  desktop the engine has both: it opens the input chosen in the settings for as
  long as they talk, and the page reads it with `tap input` and speaks with
  `pour output`. In a browser the page opens the microphone itself.
- What its own voice sounds like in the room is not taken for the person: the
  microphone counts as silent while it speaks, and 0.4 seconds longer. So it can
  be interrupted only by somebody who has it in their headphones. Music from the
  same speakers is still heard, so a loud room needs headphones or the
  talkback below.

### With an audience

The voice comes out where the music does. Where an audience hears that, an
`audio.talkback` in the patch takes its place: the same press then begins the
call there, and nobody but the person hears it.

`audio.talkback` stands between a microphone and all that it goes to. Added on
the canvas it takes the microphone and the headphones there are, or brings them:

```
node mic    audio.in
node pads   midi.in name="Minilab3 MIDI"
node talk   audio.talkback
node out    audio.out
node phones audio.cue
wire mic.audio  -> talk.audio
wire talk.audio -> out.audio
wire talk.ears  -> phones.audio
```

Put a pad on `held` (or a foot switch on `press`), as on any control. While it is held, what is said goes
to the assistant and the audience hears nothing; let go, and it works while the
person plays on. With `through` on, the audience hears it too. Everything else
is wires: a second microphone, a gate in front, `said` to a headphone. The page
listens to `said` of every such node by itself (`src/ai/voice/talkback.ts`). The
engine holds the microphone, so nothing has to be on the screen.

`ears` is for their headphones alone: one short note once the words are
understood, two that rise when it is done, two that fall when it was not, the
assistant's voice in a call, and whatever they wire into `mix`, which goes down
while it speaks.

A pad on `call` begins a conversation. The next press mutes them and nothing
else: the assistant goes on with what it is at and still answers, in `ears`, and
one more press has it hear them again. The cross at the pebble ends it, once what
it is at is done, and it ends by itself after five minutes muted with nothing to do.

### Who talks

With Codex it is Codex's own voice call, on the person's own sign-in
(`src/ai/assistant/call.ts`). One model talks with them and hands what they want
on to the thread, which has our tools. The page starts that thread before
anybody calls, so that a call is answered in about a second. The shell carries
the sound over WebRTC (`src-tauri/src/assistant/call.rs`); the engine fills
`voice` with it (`pour`).

That is only so with **My computer**. Codex refuses a call in a thread that is
shut off from everything else, and one that is not reached files and the
person's other tools when we tried. Do not loosen **Openjammer only** to get it.

With every other assistant, and with Codex in **Openjammer only**, they
talk in turns (`src/ai/voice/turns.ts`). A pause of 0.8 seconds
says that they are done; what they said is an ask like any other, heard by the
ears below; and the answer is said aloud by a voice on this computer, Supertonic
2 (`src/ai/voice/voice.worker.ts`). It is fetched the first time, 260 MB; until
it is there the short notes tell how it went. Who speaks is told by how loud it
is beside the room, so a microphone that also hears the monitors needs a gate in
front.

Who listens, the first that can (`src/ai/voice/ear.ts`):

1. The ears of the assistant that is asked. **Claude Code** by its own
   dictation, while the person speaks: it runs in a terminal nobody sees, with
   `said` as its microphone, and hands back the words by a hook. That needs
   PipeWire, so it is there on Linux; Claude Code asks once whether it may trust
   the folder it starts in, and the app passes that question on. **Codex** gets the sound itself, for
   its model has ears.
2. **Superwhisper**, where it is installed, by its command. It types nothing
   anywhere.
3. The small recogniser the page brings.
