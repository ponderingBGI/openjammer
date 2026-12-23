# What goes where

| Part | What belongs in it |
|---|---|
| **A kind** (`core/kinds/`, or beside a patch) | Anything that makes or changes sound, values, text or pictures. This is the default. |
| **The engine** (`core/oj-core`, `core/oj`, `core/oj-web`) | Only what every patch needs and no kind can do: compile and run a patch, keep time, merge edits, reach a sound card, a MIDI device or a file. |
| **The desktop shell** (`src-tauri/`) | What only an app on the computer can do: start the engine, choose folders, install updates, run the agent. |
| **The interface** (`src/`) | Everything a person sees and touches. |

Ask in this order:

1. Can a kind do it? Then it is a kind. A kind has no imports, so it can break nothing but itself.
2. Must it be the same in a page and on the desktop? Then it goes in a crate that both `oj` and `oj-web` use (`oj-core`, `oj-timeline`, `oj-transport`, `oj-notes`, `oj-render`).
3. Does it reach the computer (files, devices, processes)? Then it goes in `oj`, or in the shell when it is about the app and not the patch.
4. Is it about how something looks or is edited? Then it stays in TypeScript.

The interface never works out sound. It sends ops and requests and shows what the engine answers, so a file, an agent and a second page can do the same.

## 9. One core, two clocks — offline render is not a third executor

Playing and rendering run the same patch through the same code. A sound card's clock drives one, a plain loop the other. There is no second engine for mixdown: change a kind and both change.
