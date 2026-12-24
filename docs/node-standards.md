# The face of a node

How a kind of the engine looks and behaves on the canvas. How to write the kind itself: [core/docs/kinds.md, "A kind"](../core/docs/kinds.md#a-kind).

## A new kind needs no face

Put a kind's folder in `core/kinds/`, or in `kinds/` beside a patch, and the ask field finds it by its name. The canvas draws its card from its ports (`src/components/Nodes/CoreFace.tsx`):

| Input | Control |
|---|---|
| a number with a `min` and a `max` | a dial, however many there are; it goes by `step` where the kind says one (`step=1` counts) |
| a number with no end on one side | the number itself, to pull sideways or type |
| `choices=off,on` | a switch |
| other `choices` | the choices side by side, as pictures where each word has one (`src/components/params/choicePaths.ts`), or a menu where they are many |
| text | a field |
| a colour | a colour well |
| bytes (a sample, a font) | a well to drop a file on |
| a trigger | a button |
| a number a cable feeds | the same dial, moving with what the cable brings |
| text, a colour or bytes a cable feeds | its name and what came |

Each control has its input's socket beside it. An input with no control, such as notes or sound, has its socket at the top of the card.

So good ports make a good card. Give each input a range, a unit and a default that sounds right, and name it in one plain word. The card shows the name as words (`src/core/portWords.ts`: `loop_start` is "Loop start") and the value in the unit it reads best in ("5 ms", "+7 st").

An effect has a button beside its name that takes it out of the sound and puts it back (`EffectSwitch.tsx`), and `0` does it for all the chosen ones. What makes a sound of its own has the same button with a speaker on it, a mute. It is there for every kind the engine calls `switched`, so an effect needs nothing for it ([Taking an effect out](../core/docs/kinds.md#taking-an-effect-out)).

Under the controls an open card reads out the number, text and colour outputs. An output called `said` is a sentence there, only while the kind's first output holds nothing: say in it what is missing. How far a job is (`busy`, `progress`) is no row, and a socket only while a cable is in hand.

## When the general card is not enough

What the interface knows of a kind beyond its ports is in one file, `src/core/cards/<kind>.ts`, and a panel of its own is the default export of `src/components/Nodes/faces/<kind>.tsx`. Both are found by their names, so a new kind adds its files and touches no list that others are working on. `src/core/cards/card.ts` says all that a card can hold; `text.lyrics` and `audio.tuner` are examples.

A sound that people know by a name of its own, and that is only a setting of a kind, is no kind: it goes under `ready` on the card of that kind. "Telephone" is an `audio.filter`, "Hall" an `audio.reverb`. It is found by its name, and the card is called so.

`liveFaces.ts`, `kindWords.ts`, `shownInputs.ts` and `shownOutputs.ts` gather the cards, and hold what all the recorded instruments share: they name no single kind. Ports that come in rows (steps, drawbars, a looper's layers) have their names in `src/core/kindPorts.ts`.

Then run `bun run kinds`: it writes the kind's ports, as the engine says them, into a file of its own for the interface's tests.

| You need | Where |
|---|---|
| a panel above the dials (a keyboard, a list of takes) | `panel` in its card, drawn in `faces/<kind>.tsx` |
| to fold away inputs that are seldom turned | `folded` in its card |
| more dials than a card has room for, as a synthesizer has | `groups` in its card, each with a name and at most six to a row, and in `front` the few a hand goes to first: those are on the card, all of them inside it |
| a card that does nothing until it has its sound, as a sampler | the inputs that hold it in `plays` in its card: with a sound in none of them the card is one place for it (`SoundWell.tsx`) and its other controls come with the sound |
| an input that is a socket and no control | `socketOnly` in its card |
| a name that says more than the id's last word | `name` in its card: the field and the card both use it, and no two kinds have the same |
| a picture of a note of an instrument, or of what an effect does to the sound, with beads to turn it by | a `Drawing` in `src/components/Nodes/drawn/` (`note.ts`, `effects.ts`), and the inputs its beads turn in `pictured` in its card |
| something that is drawn in by hand, as a sequencer's steps or an organ's drawbars are | a component of its own in `drawn/` (`StepGrid.tsx`, its arithmetic in `steps.ts`), one gesture one undo, each part a `slider` for the keyboard |
| to turn dials of other cards, as the fader between two moods does | outputs wired to them, and a case in `useDialled` (`src/components/Nodes/useDialled.ts`) if a hand may still turn them, with a word to `hub.turned` (`src/core/coreValues.ts`): such a dial shows what the engine says, which comes too late for the hand's next step |
| a recorded instrument | a row in `src/components/Nodes/drawn/bodies.ts`: a neck with strings, a row of keys, bars or strings, or a tube, by its measures; the card plays it and the shelf shows it. Without one it is a wave, as a synth is |
| something else that is played where it stands, as the drum kit is | `pressKey` and `releaseKey` with the node's own id (`src/core/coreKeys.ts`): the engine takes a note straight to an instrument. `useHands` (`drawn/useHands.ts`) is the mouse, the pen and each finger on it. `useStruck` (`src/core/useStruck.ts`) says what anything else plays on it |
| one of the older hand-made faces (multiplier, speaker) | a row in `FACE_TABLE`, `src/core/faces.ts` |

`src/engine/registry.ts` holds the ten cards the canvas draws. Every kind without a face of its own is one of them, `effect`, and takes its name and dials from the kind. A new kind does not go there. `bun run oj doctor --check node-registry` checks that the ten agree with `NodeWrapper.tsx`. The other node types of the old app are in `src/engine/oldNodeTypes.ts`, which only the importer and old songs read. Nothing there may change: an old song's wires and lanes go by its port names and parameter numbers.

## Rules

1. **No dead control.** Every control sets an input or fires a trigger of the node.
2. **Show only what the engine says.** Meters, playheads and lamps read watched outputs. When there is nothing to read, the card says it is empty.
3. **Every edit can be undone.** One gesture is one step.
4. **State lives in the patch**, so it is there after a reload.
5. **Errors stay on the node**, in a tinted pill. No dialog, no stolen focus.
6. **Quiet at rest.** A node that passes sound through does not change it until it is turned.
7. **Everything works from the keyboard.**
- **No `:has()` over a whole card.** The browser then works out the look of the whole canvas again whenever anything on
  it comes or goes: a tenth of a second with 150 cards. What lies in a card tells it so with `useTells`, and a rule asks
  for that attribute (`data-off`, `data-folds`).

## Drawing

[DESIGN.md](../DESIGN.md) is the source. What matters most for a card:

- `NodeShell` and `PortRow` of `@openjammer/oj-ui` own the card, its header, its sockets and its selection. A node's stylesheet styles only what is inside the body.
- Use the parts of oj-ui: `Knob`, `ValueScrubber`, `ParamRow`, `Toggle`, `SegmentedControl`, `Select`, `KeyTile`, `Meter`, `StatusPill`.
- Use design tokens only: no literal colours and no fallback in `var()`.
- Nothing glows but live sound. No status dots. No motion rules of your own.
- Words on hover go through `src/hints.ts` and `Hint`, never a `title`.
- A control that comes only under the pointer takes no press before it could be seen (`EffectSwitch.css`): a hand that
  goes straight for a card must not silence it.

## Try it

Play sound through it. Turn every control and hear it. Undo each one. Reload. Look at it in Light and Dark.
