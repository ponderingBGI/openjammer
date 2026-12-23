# Pictures from models

## Your ComfyUI workflows as nodes

Openjammer does not rebuild [ComfyUI](https://github.com/comfyanonymous/ComfyUI); it uses it. While the add-on `comfyui` is on, every workflow you save in ComfyUI is a kind, `comfy.<its name>`, found again within seconds of a save. No "Export (API)" is needed. The models, the node packs and the work stay in ComfyUI.

```bash
oj comfyui scan               # look now, and list the kinds
oj make comfy.snow-fox prompt="a fox in the snow" --out made
```

- **Its sockets.** A workflow with inputs and outputs chosen in ComfyUI's App Mode has exactly those. For another one they are read from the graph: its files, its prompts, what its author lifted onto a subgraph, a few numbers, and what it saves. Pictures are `picture`; sound (a WAV file), video and other files are `bytes`. `take` 1 uses the seeds the workflow was saved with; every other take has seeds of its own.
- **Blueprints.** The blueprints ComfyUI ships and the ones you made are kinds as well, once everything they need is installed.
- **Where ComfyUI is** is this computer's setting and never the patch's: `OJ_COMFYUI`, else the address in `~/.config/openjammer/comfyui`, else `127.0.0.1:8188` and `:8000`. `https` addresses are refused for now.
- **Going away and coming back.** The kinds lie in `~/.cache/openjammer/comfy` (`OJ_COMFY_KINDS`), so a patch opens while ComfyUI is closed. A workflow deleted in ComfyUI is no kind any more.
- **Only what matters makes a new result.** Moving nodes about in ComfyUI changes nothing here. A changed setting gives a new kind, and its node waits for a press.
- **A workflow file.** Drop one on the canvas (or `oj workflow add song.oj file.json`), saved the ordinary way or exported for the API, and it is a kind beside the patch, `kinds/comfy.<file name>/`. It is read with the nodes your ComfyUI has, so ComfyUI has to be open; nothing is saved there, and nothing runs before you press Make. A workflow you already have in ComfyUI is that one's node, not a second. Dropping it is the yes to run it on this computer.
- **A picture ComfyUI made.** Drop its PNG file on the canvas while ComfyUI is open, and it is the workflow that made it, with the picture made already: change a word and press Make to go on from there. With ComfyUI closed, or when that workflow makes more than the one picture, the file is a picture as any other.
- **What is missing.** A workflow that needs a node or a model your ComfyUI lacks still becomes a node, and says what it lacks. ComfyUI is asked again every half minute; once the node is installed, the kind gets the sockets it could not show before.
- **Allowing.** Workflows from your own ComfyUI run without `oj grant`: turning the add-on on is the yes. A patch keeps a copy of each workflow it uses in `kinds/comfy.<name>/`; on another computer that copy is allowed first, like any worker, and then runs on the ComfyUI there.
- **A run** shows ComfyUI's own progress and previews. Stopping it cancels that job on the server and no other. A workflow with nodes that call a paid service says `costs attempt`.
- **Going inside.** The canvas inside such a node is ComfyUI itself, its real page, on that workflow. Save there and the node follows. ComfyUI answers no page of another site, so the engine opens a gate on `127.0.0.1` with a secret word in its address (`oj/src/comfy/gate.rs`) that hands on what its page asks, and adds one script that opens the workflow and says whether it has changes. Nothing is installed in ComfyUI. A blueprint, and a workflow that came with somebody's patch, opens as a workflow that is not saved yet. A browser without `Cross-Origin-Embedder-Policy: credentialless` (Safari) does not show it in the web page.
- **The way back.** A picture ComfyUI saves carries the workflow with the values that made it, so dropping it on ComfyUI opens just that.

The worker is `oj` itself (`oj/src/comfy/`), and `oj-comfy/` reads the workflows.

## Making pictures with a model

Four shipped kinds make a picture from a text. All are jobs run by a worker written in Python 3 with the standard library only, so they need `python3` on the path and nothing else installed.

**The generator contract.** A kind that makes pictures has these ports, with these names and meanings, so that one card drives any of them and a node can change its generator and keep its wires. A kind may add its own ports after them.

| Port | Type | Meaning |
|---|---|---|
| `prompt` | text | What to make |
| `image` | picture, optional | A picture to start from or to follow. Wired: the generator edits or follows it. Not wired: text to picture |
| `image2`, `image3`, `image4` | picture, optional | More references, such as a face, a style or a product. A generator that takes fewer makes the picture with those it takes and says in `said` which it did not use; one that takes none fails with a line that says so |
| `shape` | text | `square`, `wide`, `tall` or two numbers such as `16:9`. The generator makes the nearest size it offers and says which |
| `take` | number | Changes nothing in the request, or is the seed where there is one. Another take is another picture of the same thing |
| `picture` (out) | picture | The result |
| `said` (out) | text | What the generator reported: the model, the size it made, and its own words when it changed or refused something |

- No secret and no sign-in is ever an input: a patch is text that people pass on. A generator uses the sign-in of the computer it runs on (`codex login`, the Antigravity CLI's Google sign-in, a key in an environment variable).
- A result is kept under its inputs, as for any job. The same node with the same words gives the kept picture at once; `take` asks again. A generator makes a picture in a served patch only when pressed (`make <node>` at it or above it, the card's Make, Enter in a field) or when it is live on this computer: new words wait for the press, and a kept picture answers at once without one.
- One node, one picture. Four variations are four nodes that differ in `take`.
- A failure is one line a person can act on: not signed in (with what to run), a limit reached (with when it resets, where the tool says), refused by the service (its own words).
- The model's name is an input with a default, never a hidden constant.

All four follow the contract, with the ports in this order and each kind's own after them. They say `sends openai`, `sends google`, `sends comfyui` and `sends openai`, and all four `costs attempt`. Their progress words are `starting`, `asking`, `making` and `fetching` (Codex and agy), and `sending`, `queued`, `making` and `fetching` (ComfyUI, with the sampler's steps done of its steps, and the images API). A generator with no words and no picture asks nothing and fails with `write what to make in 'prompt'`, which the Picture card does not show as a failure.

- `picture.codex` asks [Codex](https://github.com/openai/codex), OpenAI's command-line agent, to make the picture with its image tool, on the person's own ChatGPT plan: no key, no price per picture, about 30 seconds each. It starts `codex exec` in an empty scratch folder (`needs program codex`) and reads the PNG Codex saved in `~/.codex` (`needs files write ~/.codex`). The prompt goes to Codex as quoted data. Codex's shell tool, web search, browser, apps, plugins and MCP servers are switched off, it starts in an empty scratch folder, and on Linux it runs inside the worker's Landlock confinement. Its file-editing tool `apply_patch` cannot be switched off and stays, held by Codex's own rules to writing no file (`--sandbox read-only`). `OJ_CODEX` names another command to start in its place. Its README says what a hostile prompt can and cannot do.
- `picture.banana` asks the [Antigravity CLI](https://antigravity.google) (`agy`), Google's command-line agent, to make the picture with its built-in `image-generator` subagent, on the person's own Google AI plan: no key, no price per picture, about 30 to 45 seconds each. It starts `agy -p` in an empty scratch folder (`needs program agy`), with a home folder of its own there that holds a copy of the sign-in (`needs files read ~/.gemini/antigravity-cli/antigravity-oauth-token`) and nothing else, so it writes no file of the person's. The tool saves a JPEG, which the kind reads with its own decoder in plain Python (`jpeg.py`). The tool does not say which model made the picture: that is Google's choice, and `model` is the model of the agent that calls the tool. agy's settings for the run refuse every tool but the image subagent, and the worker stops a run whose events show any other tool (a newer agy may have tools the settings do not name). agy and what it starts end with the job, also on `cancel` and on new inputs, and the copy of the sign-in goes with the scratch folder. `OJ_AGY` names another command to start in its place. Its README says what a hostile prompt can and cannot do.

- `picture.comfyui` is what ComfyUI was used through before its workflows were kinds. It runs for the patches that have it, and the app offers it nowhere: for anything new, use [your ComfyUI workflows](#your-comfyui-workflows-as-nodes). It sends the job to a [ComfyUI](https://github.com/comfyanonymous/ComfyUI) server, `127.0.0.1:8188` unless its `server` input says otherwise: on the person's own hardware a picture costs only its time. Its own inputs are `negative`, `checkpoint`, `steps`, `cfg`, `strength`, `workflow`, `server`, `wait`, `size` (the short side the shape is made at), and `width`, `height` and `seed` as an older patch says them: an exact size that wins over `shape` while set, and the seed of take 1 (take *n* is seed + *n* - 1). Wire a picture into `image` and it changes that picture instead, by `strength`. A workflow of your own, exported from ComfyUI in its API format, goes in the kind's `workflows/` folder with `"$prompt"`, `"$seed"`, `"$image2"` and the other input names where the patch should fill in a value; `workflow` names it. A job that is stopped (`cancel`, the node going, a press for new inputs) or runs out of `wait` is asked to leave the server, by the id ComfyUI gave it: a ComfyUI from v0.26.0 on cancels that one job, waiting or running; an older one only takes it off its queue, and one it already runs runs on, as its `/interrupt` could stop another person's job. Its fail line says what came of it. It says `sends comfyui` because a manifest line cannot follow `server`, which may name another computer.
- `picture.openai` sends it to a service with an OpenAI-compatible images endpoint (`POST <url>/images/generations`, and `/images/edits` with pictures in), for a computer without a GPU. Its own inputs are `model`, `url`, `wait`, and `width` and `height` as an exact size. The key is never in the patch: `OPENAI_API_KEY` goes only to `https://api.openai.com/v1`, `OJ_IMAGES_KEY` goes only to the address the person names in `OJ_IMAGES_URL`, and any other `url` gets no key, so a patch cannot point either key at a host of its choosing. A request with a key follows no redirect. The default `model` is `gpt-image-2`.

```bash
codex login                                    # once, for picture.codex
oj grant picture.codex examples/imagine.oj
oj render examples/imagine.oj --seconds 1 --pictures .
agy                                            # once, for picture.banana: sign in with Google
```

The address of the server is an input and not a `needs` line, because the job's result is kept under its inputs: a picture from another server is another result. A secret such as a key is never an input, because a patch is text that people pass on. A failure says what to do about it in the line `oj render` prints: the server cannot be reached, the checkpoint is not on the server (with the list of those that are), ComfyUI's own error from a node, the key was refused, or the service took longer than `wait`. Each kind's README says more.

### The describer contract

A describer takes a picture and gives back words. These are its ports, in order, so you can change describers and keep the wires. A kind may add ports of its own after them.

| Port | Type | Meaning |
|---|---|---|
| `image` | picture | The picture to describe. Without one the job fails before asking the model |
| `subject` | text | The class, such as `woman`, `horse` or `saddle`. Empty unless set |
| `trigger` | text | A word you make up for this one subject. Empty unless set |
| `style` | text | `training` (the default) for one caption line, `alt` for plain alt text |
| `take` | number | Starts at 1. Change it to ask again |
| `model` | text | The model to ask. Leave it empty for the describer to choose |
| `wait` | number | Seconds to wait, 300 unless set, from 1 to 590 |
| `caption` (out) | text | Plain words, at most 600 characters. A training caption starts with the trigger and the class when both are set |
| `said` (out) | text | The model when known, whether the caption was trimmed, and the model's own words if it refused |

[`caption.codex`](../kinds/caption.codex/README.md) uses your ChatGPT plan. **The photo leaves your computer** and goes to OpenAI, along with the two labels for training. For photos of people who did not agree to that, use a local describer or write the words yourself. As with `picture.codex`, sign in with `codex login` and allow the worker with `oj grant caption.codex`. A refusal leaves the caption empty. Read `said` and check each caption before training.

### Making a training set

Make the set before you play. Adding a full-size photo or drawing the sheet can keep the engine busy long enough for the sound to drop out. Use `oj make` or `oj render` while preparing the set.

Bring each photo in through `picture.file` (`oj blob add horse.oj field.jpg photo.file`). Wire its picture to the describer's `image` and to [`dataset.add`](../kinds/dataset.add/README.md), and give the latter the `caption`. Name the pose, tack and light that can change between photos. Leave the horse's coat and markings out so the trigger can learn them. Wire each `dataset` to the next `dataset.add`, then the last to [`dataset.sheet`](../kinds/dataset.sheet/README.md). [`examples/dataset.oj`](../examples/dataset.oj) does it with three pictures and captions written by hand.

```sh
oj make dataset.add image=@field.jpg caption="nqzr horse trots past a gate in evening light." --out set
mkdir photos
tar -xf set/dataset.tar -C photos
```

That makes a set of one. For several, expose the last `dataset` from [a kind made of a patch](groups.md#a-kind-made-of-a-patch) and run `oj make` on that kind. In both cases `--out set` writes `set/dataset.tar`. Point AI Toolkit at the folder you unpacked it into. `oj make` does not yet read a dotted input from `@file`.

`ctl.probe` is a host kind with its own clock: it reads four numbers `rate` times a second, and `oj render --values FILE.csv` writes what it read. `ctl.print` is its twin for text: `oj render` prints a line each time the text it reads has changed. `oj check <patch> --clocks` lists the clock of every node. `examples/follow.oj` reads a level from the audio clock and a sweep that runs on the probe's clock.

One thread runs every clock today, in time order: ticks that are due at the same moment run with a clock that another reads from first. Clocks on their own threads arrive with live output.

Kinds are looked up in this order, and the first folder that has a kind wins, so a patch can override a shipped kind by copying its folder:

1. `kinds/` beside the patch
2. `--kinds DIR`
3. `$OJ_KINDS`
4. `~/.config/openjammer/kinds`
5. the plugins found by `oj plugins scan`, then the copies of their manifests a patch keeps in `song.oj.plugins`
6. the shipped `core/kinds`
