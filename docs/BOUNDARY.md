# What goes where

| Part | What belongs in it |
|---|---|
| **A kind** (`core/kinds/`, or beside a patch) | Anything that makes or changes sound, values, text or pictures. This is the default. |
| **The engine** (`core/oj-core`, `core/oj`, `core/oj-web`) | Only what every patch needs and no kind can do: compile and run a patch, keep time, merge edits, reach a sound card, a MIDI device or a file. |
| **The desktop shell** (`src-tauri/`) | What only an app on the computer can do: start the engine, choose folders, install updates, run the agent. |
| **The interface** (`src/`) | Everything a person sees and touches. |

Ask in this order:

1. Can a kind do it? Then it is a kind. A kind has no imports, so it can break nothing but itself.
2. Must it be the same in a page and on the desktop? Then it goes in a crate that both `oj` and `oj-web` use (`oj-core`, `oj-timeline`, `oj-transport`, `oj-notes`, `oj-render`, `oj-sound`, `oj-player`).
3. Does it reach the computer (files, devices, processes)? Then it goes in `oj`, or in the shell when it is about the app and not the patch.
4. Is it about how something looks or is edited? Then it stays in TypeScript.

## Another program does it well already

Then OpenJammer uses that program. It does not build its own version of it, however tempting. ComfyUI is the example to follow ([how it works](../core/docs/pictures.md#your-comfyui-workflows-as-nodes)):

- **What the person made there is a node here**, under its own name, with real sockets that fit everything else on the canvas. Nothing is exported by hand.
- **Going inside the node is that program**, its own window or page, on that very thing. Saved there, it changes here.
- **The program keeps what is its own**: its files, its models, its extensions, its settings. Nothing is installed in it without asking.
- **When it is closed or lacks something**, the patch still opens and the node says so in the program's own words.

Write something of our own only where it makes working with the program better, never to compete with it.

## Where something is drawn and where it is worked out

The interface never works out sound. It sends ops and requests and shows what the engine answers, so a file, an agent and a second page can do the same.

## 9. One core, two clocks — offline render is not a third executor

Playing and rendering run the same patch through the same code. A sound card's clock drives one, a plain loop the other. There is no second engine for mixdown: change a kind and both change.
