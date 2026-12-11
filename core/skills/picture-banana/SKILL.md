---
name: openjammer-banana-pictures
description: Make or change a picture from an Openjammer patch with the Antigravity CLI (agy) on the person's Google AI plan, through the picture.banana kind. Use when a patch has or needs a picture.banana node, when asked for a picture with Gemini or Nano Banana without a key, or when such a job fails.
---

# Pictures with the Antigravity CLI, for agents

`picture.banana` is a worker kind: it starts the person's own `agy` program, asks its built-in image subagent for one picture and gives the patch that picture and a line of text, `said`. It has the same ports as `picture.codex`, so read `skills/picture-codex/SKILL.md` for the loop (add the node, wire `picture` and `said`, check, render, read `said`, look at the PNG). This page says only what differs. The kind's README (`core/kinds/picture.banana/README.md`) lists every input.

The sign-in and the plan's limits are the person's. Every picture counts against them, so do not render to "see what happens".

## What differs from Codex

- `oj grant picture.banana <patch>` shows the network, the `agy` program and its install folder, the one file that holds agy's sign-in (read only), the variable `OJ_AGY`, and that it sends its inputs to Google and costs an attempt. Let the person run it.
- `oj make picture.banana prompt="..." --plan` costs nothing and says the same; `oj make picture.banana prompt="..." --out DIR --json` makes one picture without a patch, as for Codex. Ctrl-C stops agy too, and the report says `stopped`.
- `shape`: `square`, `wide` (3:2), `tall` (2:3), or any of `3:4`, `4:3`, `9:16`, `16:9` exactly. Other numbers get the nearest, and `said` says what was asked of the tool. A square is 1024x1024, wide 1248x832.
- `model` is the model of the agent that calls the image tool, `gemini-4-neon-low` unless set. It does not choose the picture's model: the tool does not say which one that is, so do not tell the person it is any named model. `agy models` lists the names.
- A picture takes about 30 to 45 seconds.
- As for Codex, a served patch makes a picture only when pressed (`oj tell <patch> make <node>` at it or above it, Make on the card, Enter in a field), or when the person made the node live: new inputs wait with `job <node> waiting press`, and a kept picture answers at once.

## When it fails

| The line says | Do |
|---|---|
| `the Antigravity CLI is not signed in` | tell the person to run `agy` once in a terminal and sign in. Do not sign in for them |
| `the Google plan's limit is reached` | quote agy's words. Do not try again before the time it names |
| `agy does not know the model` | pick a name from the list in the line, or set `model` back to its default |
| `the service refused: ...` | quote its reason. Change the prompt only if the person agrees to what you change |
| `agy stopped: it tried to use its tool ...` or `it began to use its tool ...` | the prompt asked for more than a picture (commands, files, the web). Write it as a description of the picture only. If the prompt is plainly a picture, agy may be newer than the kind: tell the person |
| `no picture came back` | quote what agy said. Render once more at most |
| `agy is not installed` | tell the person the line's words |
| `did not finish in N s` | raise `wait` once (at most 590) |

## What it does not do

It makes one picture a job, in seven proportions. It does not run in a browser page. agy's settings for the run refuse every tool but the image subagent, and the worker stops a run that uses any other tool, so a prompt that asks agy to run commands, read files or search fails or makes only a picture. The instruction that the prompt is only a description is a request to the model, not a lock: the kind's README says what holds.
