# picture.comfyui

Makes a picture with a [ComfyUI](https://github.com/comfyanonymous/ComfyUI) server: from a text, or from a picture and a text. The server can be on this computer, where a picture costs only its time, or on another one with a GPU.

```
node gen  picture.comfyui prompt="a lighthouse at dusk, oil painting" checkpoint="v1-5-pruned-emaonly.safetensors" shape="wide"
node show picture.out
wire gen.picture -> show.picture
```

- It is a **job** run by a **worker**: `worker.py`, a Python 3 program that needs nothing but the standard library. It sends the job to the server, follows it and reads the PNG it gets back.
- It follows the generator contract (`core/README.md`, "Making pictures with a model"): `prompt`, the pictures `image` to `image4`, `shape`, `take`, and the outputs `picture` and `said`. Its own inputs come after them.
- `prompt` is what to make and `negative` what to keep out. `steps` and `cfg` go to the sampler.
- `shape` is `square`, `wide` (3:2), `tall` (2:3), or two numbers such as `16:9`. `size` is the short side, 512 unless you say otherwise (512 for Stable Diffusion 1.5, 1024 for SDXL and Flux); the long side follows from the shape, at most 4096. Both are rounded to a multiple of 8, as Stable Diffusion works in blocks of 8 pixels.
- `width` and `height` are an exact size, 0 unless you say otherwise. While either is set the shape is not used, nor checked (the one left at 0 is 512, as it was before `shape`), and `said` says so. The card sets both back to 0 when you choose a shape.
- `take` is the seed: take 1 is seed `seed`, take 2 is `seed` + 1, and so on, never wrapped round (ComfyUI takes seeds far larger than the largest `seed` plus the largest `take`). `seed` is 1 unless you say otherwise, so `take` alone is enough. Another take is another picture of the same thing.
- `checkpoint` is a model file in the server's `models/checkpoints` folder. Leave it empty and the job fails with a list of the ones the server has, before anything is sent.
- `server` is the server's address, `127.0.0.1:8188` unless you say otherwise. `http://` is added when no scheme is given; `https://host` works too.
- **A picture in.** Wire a picture into `image` and it is uploaded to the server and changed by the prompt instead of made from noise. `strength` says how much: 0 keeps the picture, 1 makes a new one. The shipped workflow then makes the size of that picture. The shipped workflows take one picture: a picture in `image2` to `image4` is not used, and `said` says so. A workflow of your own can take them all (below).
- No words and no picture: nothing is asked of the server, and the card shows no failure. A picture and no words is still asked, picture to picture, when the workflow takes that picture: the shipped ones take `image` only, so no words and a picture in `image2` alone fails before anything is sent.
- `wait` is how long to wait for the server, 600 seconds unless you say otherwise, for the whole job: it is one time by which the job ends, which every question to the server keeps to however its answer comes in, so a server that takes the connection and never answers, or answers a little at a time, fails in `wait` too. An answer that comes after it is not used. A job that takes longer fails, and the worker then tries, for at most a few seconds more, to take it off the server (see Stopping); the fail line says what came of that.
- **Stopping.** `cancel`, the node going, the engine ending (Ctrl-C) and a press of Make for new inputs stop a job that runs. New inputs alone do not: a job pressed for runs to its end, and its picture is kept under the inputs it was pressed for. A stopped job is asked to leave the server before the worker ends, by the id ComfyUI gave it, so that the next job does not wait behind it. That is an attempt; what the server does is up to it:
  - A ComfyUI from v0.26.0 on is asked to cancel that one job (`/api/jobs/<id>/cancel`): it takes it off its queue while it waits, and interrupts it while it is the one running.
  - An older one is only asked to take it off its queue (`/queue` with `delete`). A job it already runs runs on to its end: its `/interrupt` stops whatever runs, which may be another person's job (it names no job before v0.3.57, and later it looks at the queue before it interrupts, as another job may start in between), so it is never sent.
  - A job whose sending was not answered in time may be on the server all the same: it is asked to let go of it by the id it was sent with (which ComfyUI keeps from v0.3.45 on), and the fail line says it may still be there.

  The pictures it uploaded stay in the server's `input` folder, named by their content, as ComfyUI keeps every upload.
- `said` is one line: the workflow when it is your own, the checkpoint, the size and shape, the seed, the pictures it took and at what strength, and what it did not use. A workflow of your own is said to use the checkpoint and the seed only when it says `$checkpoint` and `$seed`: one that holds its own is not said to use the patch's.
- While it works it says what it is doing beside its `progress`: `sending`, `queued` (the server has the job), `making` (with the sampler's steps done of its steps, read from ComfyUI's WebSocket), `fetching` (the picture is read). A server without the WebSocket is followed by asking for its history four times a second; the progress then moves only when the job starts.
- The same inputs give the kept result, without asking the server again. `server` is one of those inputs, so another address makes a new picture. What the server has is not: after a change of models on the server at the same address, use a `take` not used before to make a new picture. A take used before is answered with the picture kept from then.

### A patch from before `shape` and `take`

Older patches said `seed`, `width` and `height` and still load and make the same picture: `seed=7` is take 1 at seed 7, and `width=768 height=512` is that exact size. Nothing is migrated in the patch; the inputs keep their names and their meaning.

## Allow it

The worker reaches the network, so `oj render` refuses it until you allow it:

```bash
oj grant picture.comfyui song.oj
```

It asks for `needs net` and nothing else: no files outside its folder and no environment variables. On Linux it is confined to that. The network is opened as a whole, not for one host.

It says `sends comfyui` and `costs attempt`. A manifest line cannot follow an input, and `server` can name another computer, so the honest line is that the prompt and pictures go to a ComfyUI server, wherever `server` says. On this computer that goes nowhere else. `costs attempt` because each picture is a run of the person's GPU, counted as every generator's is: `oj make --plan` counts it with the rest.

## Your own workflow

A workflow is ComfyUI's graph of nodes as JSON. The two shipped ones are in `workflows/`: `txt2img.json`, used when no picture is in `image`, and `img2img.json`, used when one is. To use your own:

1. In ComfyUI, build the workflow and save it with **Export (API)** in the workflow menu. Older versions call it **Save (API Format)** and show it once the dev mode options are on in the settings. A workflow saved the ordinary way is not in the API format and is refused.
2. In the JSON, replace each value the patch should set with its name and a `$` in front, as a text: `"seed": "$seed"`, `"text": "$prompt"`. The names are `$prompt`, `$negative`, `$checkpoint`, `$seed` (the take's seed), `$take`, `$steps`, `$cfg`, `$width`, `$height` (from the shape and `size`, or the exact size), `$strength`, and `$image` to `$image4` (the name of each uploaded picture, for a `LoadImage` node). Only a value is a place for an input, never a key. Any other name after a `$` (`"$sed"`) is refused, so a typing error does not go to the server; a text that is not a `$` and a name alone (`"$5 note"`) is left as it is. Each value goes in as JSON of its own type (a number for `$seed`, a text for `$prompt`), never as text pasted into the file. A workflow that says `$image2` needs a picture wired into `image2`, and a picture is uploaded only when the workflow says its name.
3. Copy this kind's folder to `kinds/picture.comfyui/` beside your patch, put the file in its `workflows/` folder, and set `workflow` to its name without `.json`: `workflow="upscale"`.
4. Run `oj grant picture.comfyui song.oj` again. The workflow is part of the kind, so the yes covers exactly that file, and a changed workflow gives new results instead of kept ones.

The picture that comes out is the first one a `SaveImage` node saved, by node number, or else the first one a `PreviewImage` showed.

## What to watch for

- The checkpoint is checked before the job is sent, with the list from `/object_info`. A server that does not say is sent the job anyway, and ComfyUI's own reason comes back if it refuses.
- A server that cannot be reached, a checkpoint it does not have, a workflow ComfyUI refuses, an error in a node and a picture that is not a PNG each fail the job with one line that says what to do. The node keeps the picture it last had.
- The PNG reader handles 8 and 16 bits a channel, grey, RGB, palette and alpha, and no interlacing, and reads a picture only as large as its one header says (at most 8192 a side and 16 megapixels). ComfyUI writes 8-bit RGB. An answer over HTTP is read up to 64 MiB.
- `png.py` and `talk.py` are the same files as in `picture.openai`, `picture.codex` and `picture.banana`.
