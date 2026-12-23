---
name: openjammer-codex-pictures
description: Make or change a picture from an Openjammer patch with Codex on the person's ChatGPT plan, through the picture.codex kind. Use when a patch has or needs a picture.codex node, when asked for an image without a GPU or a key, or when such a job fails.
---

# Pictures with Codex, for agents

`picture.codex` is a worker kind: it starts the person's own `codex` program, asks its image tool for one picture and gives the patch that picture and a line of text, `said`. Read `core/SKILL.md` first for patches and `oj`. The kind's README (`core/kinds/picture.codex/README.md`) lists every input. Much of `skills/picture-comfyui/SKILL.md` holds here too: one node gives one picture, change only what was asked with `oj op ... set`, quote the failure line, and look at the PNG before you say what is on it.

The sign-in, the plan and its usage limit are the person's. Every picture counts against that limit, so do not render to "see what happens".

## The loop

1. `oj kinds <patch> --json` and read the ports of `picture.codex`. They are the generator contract: `prompt`, `image` to `image4`, `shape`, `take`, `model`, `wait`; out `picture` and `said`.
2. Add the node and wire `picture` into a `picture.out` and `said` into a `ctl.print`:

   ```bash
   oj op song.oj 'node gen picture.codex prompt="a lighthouse at dusk, gouache" shape="wide"'
   oj op song.oj node show picture.out
   oj op song.oj node said ctl.print
   oj op song.oj wire gen.picture '->' show.picture
   oj op song.oj wire gen.said '->' said.text
   ```

3. `oj check <patch>`, then `oj render <patch> --seconds 1 --pictures DIR`. A picture takes about 30 seconds.
4. Read the `said:` line, open `DIR/show.png` and look at it.

The first render is refused with `allow it with: oj grant picture.codex`. Tell the person what `oj grant picture.codex <patch>` shows (the network, the `codex` program and its install folder, `~/.codex`, the variable `OJ_CODEX`) and let them run it.

## One picture without a patch

When the person wants a picture and no patch, use `oj make`:

```bash
oj make picture.codex prompt="a lighthouse at dusk, gouache" shape=wide --plan   # what would run, and whether it is kept
oj make picture.codex prompt="a lighthouse at dusk, gouache" shape=wide --out DIR --json
oj make picture.codex prompt="..." image=@DIR/picture.png --out DIR2              # start from that picture
oj make picture.codex prompt="..." --takes 3 --out DIR3                            # three takes, DIR3/take-1/ ...
oj make picture.codex prompt="the same person, in a red coat" image=@portrait.jpg --out DIR4   # a photo the person gave
```

Read the report's `status`, each job's `said` and `reason`, then open `DIR/picture.png` and look at it. `--plan` costs nothing: run it first when the person counts their limit. Ctrl-C (or SIGTERM to `oj make`) stops Codex too, and the report says `stopped`.

## Inputs

- `prompt`: the person's words, as they gave them. It goes to Codex as a description, so write what the picture shows, not instructions to Codex.
- `image` to `image4`: wire the pictures the person gave. A photo or a picture file becomes a `picture.file` node: `oj op song.oj node ref picture.file`, `oj blob add song.oj portrait.jpg ref.file`, `oj op song.oj wire ref.picture '->' gen.image`. PNG and JPEG are read, turned upright, at most 4096 a side; `ref.said` says what was read or why it could not be. `image` is the one to start from or to follow; the others are references. Say in the prompt what to take from each ("the face from the second picture").
- `shape`: `square`, `wide` (3:2) or `tall` (2:3). Other proportions get the nearest of these three, and `said` says so: tell the person.
- `take`: change it for another picture of the same prompt. The same inputs give the kept picture without asking Codex. For four variations, make four nodes that differ in `take`.
- In a served patch (`oj serve`, the canvas) a change of the inputs runs nothing: the node says `job <node> waiting press` until someone presses Make or says `oj tell <patch> make <node>`, which makes one picture for the inputs it has then (`make` at a node above it, such as the text node of its prompt, makes every generator below that node). Press only when the person asked for a picture, and never turn a node `live` for them. Inputs a kept picture answers (an undo, going back to a take) answer at once with no press. A job that failed runs again only when pressed again.
- Going back to an earlier picture costs nothing: `oj tell song.oj results gen` lists them with their inputs; set those again (and `ref.file` to the `via.image=ref.file:blob:<hash>` it names) and the kept picture answers. `oj tell song.oj results keep <hash>` keeps one as a PNG beside the patch, to start the next picture from.
- `model`: leave it empty unless the person named a model. A name that Codex does not have fails with Codex's own reason.

## When it fails

| The line says | Do |
|---|---|
| `Codex is not signed in` | tell the person to run `codex login`. Do not try to sign in for them |
| `usage limit is reached` | quote the time it resets, if the line has one. Do not try again before it |
| `the service refused: ...` | quote its reason. Change the prompt only if the person agrees to what you change |
| `no picture came back` | quote what Codex said. Render once more at most |
| `codex is not installed` | tell the person the command in the line |
| `did not finish in N s` | raise `wait` once (at most 590) |

## What it does not do

It makes one picture a job, PNG only, in three proportions. It does not run in a browser page. What holds Codex is this: its shell tool, web search, browser, apps, plugins and MCP servers are switched off; it starts in an empty scratch folder; and on Linux (Landlock, 6.2 or newer) it runs inside the worker's confinement. One tool stays on, `apply_patch`, which edits files: Codex holds it to the scratch folder by its own rules. The prompt is sent as a description and Codex is asked to only make a picture, but that request is not a lock, so do not tell the person a hostile prompt can do nothing.
