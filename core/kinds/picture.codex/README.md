# picture.codex

Makes a picture with the image tool of [Codex](https://github.com/openai/codex), OpenAI's command-line agent, on your own ChatGPT plan. There is no key and no price per picture: each picture counts against your plan's usage limit.

```
node gen  picture.codex prompt="a lighthouse at dusk, gouache" shape="wide"
node show picture.out
wire gen.picture -> show.picture
```

- It is a **job** run by a **worker**: `worker.py`, a Python 3 program that needs nothing but the standard library. It starts `codex exec` in an empty scratch folder, asks for one picture and reads the PNG Codex saved. A picture takes about 30 to 40 seconds.
- It follows the generator contract (`core/README.md`, "Making pictures with a model"): `prompt`, the pictures `image` to `image4`, `shape`, `take`, and the outputs `picture` and `said`.
- **Pictures in.** Wire a picture into `image` and Codex starts from it or follows it, as the prompt says. `image2` to `image4` are more references, such as a face, a style or a product. They are handed to Codex as PNG files with `-i`.
- `shape` is `square`, `wide` (3:2), `tall` (2:3), or two numbers such as `16:9`. Codex makes those three proportions only, so other numbers get the nearest one, and `said` says so.
- `take` is not sent. Change it to ask again with the same prompt: the same inputs give the kept picture.
- `model` is left empty so that Codex chooses. A name such as `gpt-5.5` is passed with `-m`.
- `wait` is how long to wait for Codex, 300 seconds unless you say otherwise.
- `said` says the size that came back, the model when you named one, the shape when it was not the one asked for, and Codex's own words when it added any.
- While it works it says what it is doing beside its `progress`: `starting`, `asking` (Codex has begun), `making` (the turn that makes the picture), `fetching` (the picture is read).
- Its manifest says `sends openai` (the prompt and the reference pictures go to OpenAI, through Codex) and `costs attempt` (each picture counts against your plan's limit). `oj grant`, `oj kinds --json` and `oj make --plan` show both.
- **Stopping it.** A served patch's `cancel <node>`, a Ctrl-C in `oj make`, or new inputs while it works end the worker with SIGTERM. The worker then ends Codex (which runs in a session of its own) before it goes, so Codex does not go on making a picture nobody waits for. Should the worker be killed outright (a second Ctrl-C), a small keeper process outside both process groups kills Codex and everything it started. A picture Codex had already saved stays in `~/.codex/generated_images/`.

## Sign in and allow it

Install Codex and sign in once, in a terminal:

```bash
bun add -g @openai/codex
codex login
oj grant picture.codex song.oj
```

It asks for `needs net`, `needs program codex`, `needs files write ~/.codex` and `needs env OJ_CODEX`, and says `sends openai` and `costs attempt`. On Linux it is confined to that: it starts `codex` from your path and reads the folder Codex was installed in, reads and writes `~/.codex`, where Codex keeps your sign-in and its pictures, and reaches the network. It reads no other file of yours. `oj grant` shows where `codex` is found now. On Windows the worker is not confined and keeps your whole `PATH`, so `codex` is found there as in a terminal.

`OJ_CODEX` is a command to run instead of `codex`, split like a shell would but run without one: `OJ_CODEX="codex-nightly"`. Under the confinement it must still be a program the kind may start. A command that needs more, such as a wrapper that fetches the sign-in, needs a copy of the kind with more `needs` lines.

## What Codex may do

Your prompt is text other people may have written. What holds Codex, and what does not:

- **Switched off** on Codex's command line: the shell tool, web search, the browser and computer use, apps, plugins, hooks and memories. Your Codex settings and rules are not read (`--ignore-user-config`, `--ignore-rules`), so no MCP server of yours is started either.
- **`--sandbox read-only`.** `apply_patch`, Codex's file-editing tool, has no switch; read-only holds it, by Codex's own rules, to writing no file at all, not even in the scratch folder. The image tool still saves its picture in `~/.codex/generated_images/`.
- **The scratch folder.** Codex starts in an empty folder made for the job and removed after it.
- **Landlock, where the system has it** (Linux 6.2 or newer): Codex runs inside the worker's confinement, so whatever it does can write only the scratch folder and `~/.codex`, read only what the worker reads, and start no program the kind did not name. Codex's own sandbox cannot start there, so a command it tried would be refused; elsewhere Codex's own sandbox is what holds it.
- **The prompt** goes to Codex between two lines with a word made for each job, and the instruction says it is a description and asks Codex to use no tool but image generation. That is a request to the model, not a lock: the items above are the locks.
- Only a PNG that Codex's image tool saved for this run is read: a file in `generated_images/<this run>/`. A path to anything else is ignored.
- When the job ends, by its `wait` or because the engine ends the worker, Codex and everything it started are ended with it.

## What to watch for

- Not signed in, a usage limit reached (with the time it resets, when Codex says), a refusal by the service (its own words), no picture, and Codex not installed each fail the job with one line that says what to do. The node keeps the picture it last had.
- Codex saves PNG. A JPEG or WebP fails with a message that says so.
- A `CODEX_HOME` other than `~/.codex` is not opened by the confinement.
- `png.py` and `talk.py` are the same files as in `picture.comfyui` and `picture.openai`.
