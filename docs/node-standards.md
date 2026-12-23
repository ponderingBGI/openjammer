# The face of a node

How a kind of the engine looks and behaves on the canvas. How to write the kind itself: [core/README.md, "A kind"](../core/README.md#a-kind).

## A new kind needs no face

Put a kind's folder in `core/kinds/`, or in `kinds/` beside a patch, and the ask field finds it by its name. The canvas draws its card from its ports (`src/components/Nodes/CoreFace.tsx`):

| Input | Control |
|---|---|
| a number | a dial, or a slider in a longer list |
| text | a field |
| a colour | a colour well |
| bytes (a sample, a font) | a well to drop a file on |
| a trigger | a button |
| a number a cable feeds | the same dial, moving with what the cable brings |
| text, a colour or bytes a cable feeds | its name and what came |

Each control has its input's socket beside it. An input with no control, such as notes or sound, has its socket at the top of the card.

So good ports make a good card. Give each input a range, a unit and a default that sounds right, and name it in one plain word.

## When the general card is not enough

| You need | Where |
|---|---|
| a panel above the dials (a keyboard, a list of takes) | `LIVE_FACES` in `src/core/liveFaces.ts`, drawn in `CoreLiveFaces.tsx` |
| to fold away inputs that are seldom turned | `FOLDED_INPUTS` in the same file |
| a picture of a note of an instrument, or of what an effect does to the sound, with beads to turn it by | a `Drawing` in `src/components/Nodes/drawn/` (`note.ts`, `effects.ts`), and the inputs its beads turn in `PICTURED_INPUTS` (`src/core/liveFaces.ts`) |
| something that is drawn in by hand, as a sequencer's steps are | a component of its own in `drawn/` (`StepGrid.tsx`, its arithmetic in `steps.ts`), one gesture one undo, each part a `slider` for the keyboard |
| something that is played where it stands, as the drum kit is | `pressKey` and `releaseKey` with the node's own id (`src/core/coreKeys.ts`): the engine takes a note straight to an instrument. `useStruck` (`src/core/useStruck.ts`) says what anything else plays on it |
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

## Drawing

[DESIGN.md](../DESIGN.md) is the source. What matters most for a card:

- `NodeShell` and `PortRow` of `@openjammer/oj-ui` own the card, its header, its sockets and its selection. A node's stylesheet styles only what is inside the body.
- Use the parts of oj-ui: `Knob`, `ValueScrubber`, `ParamRow`, `SegmentedControl`, `Select`, `KeyTile`, `Meter`, `StatusPill`.
- Use design tokens only: no literal colours and no fallback in `var()`.
- Nothing glows but live sound. No status dots. No motion rules of your own.
- Words on hover go through `src/hints.ts` and `Hint`, never a `title`.

## Try it

Play sound through it. Turn every control and hear it. Undo each one. Reload. Look at it in Light and Dark.
