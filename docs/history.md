# History

Every step of a project is kept, by itself. A person can look at any moment, take something from it into today, change
what was done there and have everything done since apply again on top, or go back and go on from there another way: both
ways stay, as versions to go between. Nothing is ever saved by hand, and nothing that was done is ever taken away.

## What a person sees

A clock beside undo and redo rolls a line of steps out under the top bar (`H`, or "history" by name), oldest first. Each
step is a small picture of what was done; cards that were only moved are thin ticks. The line says when it goes on after
a rest, and the name a moment was given.

- **Rest on a step** and the moment shows: the canvas and the song as they were, small. What is there today as it was then
  is faint. What is gone today is filled with ink, what is set otherwise has an edge of ink.
- **Press it** and the moment stays. A press on a card, a cable, a track or a clip in it brings that one into today, and
  nothing else changes. A card comes back with its cables, a clip with its notes, a track with what it plays through.
- **Go here**, or the mark drawn back along the line: the project is as it was then, and the later steps wait. **Back to
  now** in the top bar, or the mark drawn forward, has them all there again. Going back and changing nothing leaves no trace.
- **The first change after going back begins another version.** The one that was left stays exactly as it was, and either
  can be gone on with at any time. They have the steps up to there in common; what is taken out or changed in one version,
  also of those, is so in that one only. A version can have a name, and can be put away.
- **A step that set a value** has its dial: turned there, every later step stays. When a later step set the same dial, the
  moment says so and leads there.
- **Take out** leaves one step out as if it had never been done; **Put back** does it again. Steps taken back with Ctrl+Z
  stay in the line too, dashed, also when something else was done after.
- **A card chosen on the canvas** leaves only its own steps in ink.

All of these are ordinary edits: the sound goes on, only what differs changes, and Ctrl+Z takes them back.

## How it works

`src/steps/`, the same in the desktop app and in the browser.

- **A step is the lines that lead from the project before it to the project after it**: ops of the patch, the layout, the
  song and the insides of groups (`state.ts`). `keeper.ts` follows what the engine says of the project and compares, so
  that whatever changed it, the steps lead to it as it is: one step for each step of undo, one for what another program or
  person did, and quiet ones, not shown, for what the app does by itself.
- **The project at any moment is its base with every step up to there that is on, in turn** (`recipe.ts`). Lines are taken
  leniently: one about a card that is not there does nothing, and does what it did again once the card is back. A step
  none of whose lines find anything rests. How far a note, a clip or a card was moved is kept as a distance, so it moves on
  from wherever an earlier step leaves it.
- **What is done in a plugin's own window is one step**, though it comes in parts: the values as they are set, the step of
  undo a moment later, what the plugin holds then after that. A step written down for the first parts gives way to the whole
  one, and what a plugin does by itself soon after a step about its card is part of that step.
- **A program that conducts shows once.** One that sets the tempo anew at every scene has one step for it; the later ones
  are quiet, until a hand sets the tempo. Every moment still has the tempo it had.
- **Undo turns a step off, redo turns it on.** After a project is opened again the last 30 can still be undone.
- **A version is a path of its own along the steps.** It begins as those up to the one it left at, the same objects, and has
  a copy of a step only once that is otherwise in it. Undo after the first change in a new version takes that change back,
  and then the going back, which leads to the version before; redo leads the same way again. After a project is opened again
  undo goes on along the version it is in, into the steps it has in common with others, and changes them there only.
- **What the app or a plugin does by itself while the project stands further back is no change**: it is not written down,
  and goes when the person leaves. When a version begins there, it is a quiet step of that one. A sound that was just
  played, and what another program or person did, are changes.
- **Going back, going to another version, taking out and changing** write notes down and make one edit of the difference
  between the project as it is and as the steps then make it. None of them can be done while the song records.
- **Nothing goes that the steps do not know of.** Before any of this, what differs between the project and its steps is
  written down first, so it is a step too. While an engine still reads its files nothing is compared. A clip that hangs
  loose, its track taken by somebody else, is left alone.
- **Nothing new takes a name a step ever gave** (`src/core/keptFree.ts`): what was deleted or undone can come back, and
  two of one name would become one. So a card added where another was deleted is `reverb2` in the project's file.
- **Taking something from a moment** (`bring.ts`) puts it into the project as it is: that is a new step.

## Where it is kept

One file beside the project, `<patch>.steps` on a computer and `steps` in the project's folder in a browser. It is only
ever added to, a line of JSON at a time, and a line that cannot be read is passed over. So a fault that empties a project
is itself a step, and what was there before it is still in the line.

| Line | Says |
|---|---|
| `{"k":"base","t","lines"}` | what the project was when its first step was written down |
| `{"k":"kind","kind","lines"}` | the inside of a group, when it was first read |
| `{"k":"step","id","t","says","lines"}` | a step, of the version the project is in; `after` when an app from before there were versions put it in further back, `quiet` when the app did it by itself; `for` names steps whose doings are in it now, and which do nothing any more |
| `{"k":"more","part","lines"}` | more lines of the one before, which says `of` how many parts it is: a line of the file is at most 64 KiB. With `on`, its first line goes on from the last one before |
| `{"k":"off","ids"}`, `{"k":"on","ids"}` | these steps are taken out, or done again |
| `{"k":"at","id"}` | the project stands at this step; `null`: at the last |
| `{"k":"edit","id","lines"}` | the step does this from now on |
| `{"k":"name","id","name"}` | the name a person gave the moment; `0` is the start |
| `{"k":"strand","id"}` | the project goes on in this version, and so do the notes after it; `at` when it stands at that step of it. With `from`, `parent` and `t` it begins here: after that step of that version. With `name` or `away` it says only that about the version |

A file with no `strand` is version 1. An app from before there were versions passes these lines over, and still has the right
project: after each comes what it needs to know, `off` and `on` for the steps the versions do not have in common, an `edit`
for one that is otherwise in this version, and where the project stands. Those have the version's number in `strand`, by
which an app that knows versions passes them over. When the file was cut off among them, the rest is written once the
project is opened again. Such an app that goes on with the file writes in the version the project is in.

Each line has a number of its own, `n`, so that one written twice, by a page that went in the middle of a write, counts
once. A note of which a part is missing never came to be. A line the disk has no room for waits, and those after it.

The engine keeps the file and reads nothing in it but the sounds it names: a sound any step needs is never let go. One
page writes at a time; the others on the same engine look. The requests are in
[service.md](../core/docs/service.md) (`steps`).

Written after the edit is taken, off the audio thread: neither the sound nor the hand waits for it.
