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
  corner, and it listens instead (`src/ai/voice`): Whisper runs in a worker on
  the person's computer, so what they say never leaves it as sound. The name of
  a command ("undo", "add reverb") is done at once, without a model.
- **An agent of your own** (Claude Desktop, Claude Code, Codex) that comes in
  from outside. It gets the same tools.

## The tools

`src/ai/ask/toolbox.ts` is the list, with the words an agent reads;
`src/ai/ask/runTool.ts` carries a call out.

| Tool | What it is for |
| --- | --- |
| `edit` | change the patch and write music on the timeline: lines, taken whole or refused whole |
| `look` | read the patch, the kinds, one node (with how loud it is), how loud everything is in the mix, or the sound card and whether the letters of the computer play (`keys on` in an `edit` lets them, for somebody who wants to play now) |
| `transport` | play, stop, go to a place, set the tempo, press a button of a card (`looper.record`) and read what it says then; never one whose run costs something |
| `devices` | the MIDI devices plugged in: what each control turns, join controls to dials, draw a device no one has drawn ([devices.md](devices.md)); a drawing is not part of undo |
| `read_song`, `edit_song` | the clips of the timeline, by id and tick ([timeline.md](timeline.md)) |
| `export_song` | render the song to a file beside the patch, or as a download when the page runs its own engine |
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

`tempo 96` alone is one tempo for the whole song; places after it change it on the way, as above for
one that slows down over its last two bars. So does a meter: `meter 1=4/4 9=7/8 10=4/4` has one bar of
seven.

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

A Claude Pro or Max plan cannot be used inside another app; Anthropic does not
allow it. It works the other way round, with Claude Desktop or Claude Code
controlling Openjammer.
