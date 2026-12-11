---
name: openjammer-comfyui
description: Make or change a picture with a ComfyUI server from an Openjammer patch, through the picture.comfyui kind. Use when a patch has or needs a picture.comfyui node, when asked for an image from a text or from another picture with a local model, or when such a job fails.
---

# Pictures with ComfyUI, for agents

`picture.comfyui` is a worker kind: it sends one ComfyUI workflow to a ComfyUI server, follows it, and gives the patch one picture and a line of text, `said`. It has the generator ports of `picture.codex` (`prompt`, `image` to `image4`, `shape`, `take`, `picture`, `said`), then its own. Read `core/SKILL.md` first for patches and `oj`; this adds what is particular to ComfyUI. The kind's README (`core/kinds/picture.comfyui/README.md`) lists every input.

The server, its models and its GPU are the person's. You steer the patch; you do not install, download, start or stop anything on the server unless they ask.

## The loop

1. `oj kinds <patch> --json` and read the ports of `picture.comfyui`. Do not guess names or ranges.
2. Add or edit the node, with `checkpoint` left empty unless the server already told you a name, wire `picture` into a `picture.out` so there is something to look at, and `said` into a `ctl.print` so the render prints it:

   ```bash
   oj op song.oj 'node gen picture.comfyui prompt="a lighthouse at dusk, oil painting" shape="wide"'
   oj op song.oj node show picture.out
   oj op song.oj wire gen.picture '->' show.picture
   oj op song.oj node said ctl.print
   oj op song.oj wire gen.said '->' said.text
   ```

3. `oj check <patch>`.
4. Find out what the server has and set `checkpoint` to a name it listed (next section).
5. `oj render <patch> --seconds 1 --pictures DIR`. One second is enough: the job runs once, not in time.
6. Read the line it prints and `said` (the render prints it as `said: ...`; a separate `oj make picture.comfyui ... --json` has it in its own report, for a job of its own), then open `DIR/show.png` and look at it. Only then say what was made.

A render that worked says `jobs: 1 ran, 0 answered from kept results` and `wrote DIR/show.png`. A patch with no `audio.out` also says there is no audio to write; that is not a failure.

The worker reaches the network, so the first render is refused with `allow it with: oj grant picture.comfyui`. That yes is the person's. Tell them what `oj grant picture.comfyui <patch>` shows (`needs net`, nothing else) and let them run it. Do not run it for them unless they asked you to.

## Ask the server, never your memory

A model name that sounds right is not on the server because it sounds right. Name only what the server told you in this session.

- In a served patch (`oj serve`, the canvas) a `picture.comfyui` job, as every worker's job, runs only when pressed (`oj tell <patch> make <node>`, Make on the card, Enter in a field) or when the person made the node live: a change of its inputs says `job <node> waiting press` and sends nothing to the server. `oj render` is itself the press.
- Leave `checkpoint` empty and render once. The job fails with `name a checkpoint` and the list of checkpoints the server has. This costs no GPU time: the list is read before anything is sent.
- That holds for a workflow that says `"$checkpoint"`, as both shipped ones do. A workflow of your own without it is sent to the server as it is and uses the GPU, so do not render one to "see what is there": read the model names written in it, and ask the person which models the server has for the loaders it uses.
- When `name a checkpoint` comes with no list, the server did not say what it has. Tell the person and ask for the name; do not try names.
- Copy a name from that list letter for letter, with its ending (`.safetensors`, `.ckpt`). Do not shorten it or mend its spelling.
- If the person named a model and it is not on the list, say so and show the list. Do not put another one in its place without telling them. When they name no model, pick one from the list and say which.
- When a value is refused, the refusal carries the values that are allowed (`ComfyUI has no checkpoint ... It has: ...`, or ComfyUI's own `Value not in list`). Choose from those. Do not try a variant of the refused text.
- When you describe the result, call the model by the name in the patch, the same name every time.

A model the server does not have is for the person to fetch: tell them the file and that it belongs in the server's `models/checkpoints` folder. Model files are gigabytes, and it is their disk and their bandwidth.

## Change what is asked, nothing else

- To change a value, `oj op <patch> set gen.<input> <value>`. Do not delete the node and build it again: the wires and the kept results of the other nodes stay as they are.
- The exact values the person gave go into the inputs: their words in `prompt`, their shape, their seed. A default is not an answer to a request that named a value. A proportion goes in `shape` (`wide`, `16:9`) and the short side in `size` (512 for Stable Diffusion 1.5, 1024 for SDXL and Flux). An exact size in pixels goes in `width` and `height`, which then win over `shape`. Sizes are rounded to a multiple of 8; `said` says the size that was used, so say it when that changed what they asked for. With a picture wired into `image` the shipped workflow takes the size of that picture and the shape does nothing: for another size, change the picture before it goes in, and read the size of the PNG that came out.
- A seed the person named: `seed=<it>` with `take=1`. Take *n* is seed + *n* - 1, and `said` says the seed used.
- The same inputs give the kept picture, without asking the server (`jobs: 0 ran, 1 answered from kept results`). That is right when nothing changed. For another picture of the same thing, change `take`.
- `server` is one of the inputs a result is kept under, so another address makes a new picture. What the server has is not: after the person changed models on the server at the same address, set `take` to a value this node has not had before to get a fresh picture: a take it had earlier is answered with the picture kept from then.
- A picture in: wire it into `image`. A photo or a picture file the person gave is a `picture.file` node (`oj blob add song.oj photo.jpg ref.file`, then wire `ref.picture` into `image`), or `image=@photo.jpg` with `oj make`; PNG and JPEG are read, turned upright, at most 4096 a side. The picture is uploaded and changed by the prompt, and `strength` says how much (0 keeps it, 1 makes a new one). Wire the picture the person gave; do not leave an example picture in its place. The shipped workflows take only `image`; pictures in `image2` to `image4` reach a workflow of your own as `$image2` to `$image4`, and `said` names the ones not used.

## More than one picture

A node gives one picture: the first a `SaveImage` node saved. A batch size inside the workflow does not give the patch more.

- Variations of one thing: one node for each, alike but for `take`.
- Different styles or subjects: one node for each with its own `prompt`. Build the shared text once with `text.join` if it is long.
- Each node is its own job and is kept on its own, so changing one does not run the others again.

Say how many you made, and make as many as were asked for.

## The shipped workflows first, your own when they cannot do it

`txt2img` and `img2img` cover a text to a picture and a picture to a picture with a Stable Diffusion checkpoint. Use them when they fit: they are tested.

Write a workflow of your own only for what they cannot do: a model family that loads differently (separate model, text encoder and VAE loaders), an upscaler, a LoRA, ControlNet, inpainting. Then:

1. Copy the kind's folder to `kinds/picture.comfyui/` beside the patch. Do not edit `core/kinds/picture.comfyui` for one patch's sake.
2. Put the workflow in its `workflows/` folder in ComfyUI's API format (**Export (API)**; a workflow saved the ordinary way is refused). Start from a workflow the person exported, or from a shipped one. Do not write node class names or their inputs from memory: a server lists its own at `/object_info`, and the person can export a working graph faster than you can guess one.
3. Put `"$prompt"`, `"$seed"`, `"$image2"` and the other names where the patch should fill a value in. Only the names in the README exist. A whole value that is a `$` and a name (`"$sed"`) is refused when the name is not one of them; a text that is more than that (`"$5 note"`) is left as it is, and so is a key. Do not take literal text that starts with `$` out of a workflow. A value that has no input of the kind (a LoRA name, a sampler) is written into the workflow as it is, copied from what the server lists.
4. End it in a `SaveImage` node, or no picture comes back.
5. Set `workflow="<name>"` on the node and ask the person to run `oj grant` again: the yes covers the folder as it was, and the workflow is part of it.

A workflow with nodes that call a paid service spends the person's credits on every job that is not answered from a kept result. Ask before the first run of such a workflow, and do not change `take` to "try again" without their word.

## When it fails

`oj render` prints the reason in one line and the node keeps the picture it last had. Quote that line to the person; "it failed" is not a report. The line says what to do next:

| The line says | What it means | Do |
|---|---|---|
| `allow it with: oj grant picture.comfyui` | the person has not allowed this version of the worker | tell them; it is their yes |
| `cannot reach ComfyUI at ...`, `did not answer in ...` | no server at that address | say which address; ask whether ComfyUI runs there or `server` should be another. Do not start one, and do not try again in a loop |
| `name a checkpoint` / `ComfyUI has no checkpoint` | the list of what the server has follows | choose from the list |
| `ComfyUI refused the workflow: ...` | the server checked the graph and names the node, the input and often the allowed values | mend that input from the values it gives |
| `ComfyUI failed the job in node N (Class): ...` | a node raised while running | read the reason. `out of memory`: the graph may be fine; lower `size` (or `width` and `height`) or use a smaller model, and say what you changed. Anything else: mend that node's inputs |
| `ComfyUI did not finish in N s` | it was still working; the worker asked the server to drop the job, and the line says what came of it: taken off the server, may still be running (an older ComfyUI cannot stop one job alone), or only tried | raise `wait` for a slow model, tell the person the earlier job may still be running on the server, and render again only once they say its queue is empty. Do not send the same job again to "hurry" it: that can put a second one on the same GPU |
| `the workflow saved no picture` | no `SaveImage` or `PreviewImage` ran | add one |
| `is not in ComfyUI's API format` | it was saved the ordinary way | export it with **Export (API)** |

Name a cause only from a line you read. Anything else is a guess, and say so when you make one. After two renders that miss the same thing, stop and tell the person what you tried.

## Before you say it is done

- A render that ended well proves a picture came back, not what is on it. Open the PNG. Say what you see, or say you did not look.
- Compare the request with the patch and with `said`: every picture asked for, the model named, the size, the seed.
- If you changed the patch and did not render, say the picture shown is the one from before.
- Say when you used another model, size or workflow than was asked, and why.

## What this kind does not do yet

One picture out for each node: no video, no sound, no several pictures from one job. It does not install custom nodes or download models, and it does not read ComfyUI's canvas format. Say so when a task needs one of these; do not work around it by reaching the server some other way.

## Where this comes from

The way of working here (ask the live server and never memory, a tested workflow before one of your own, change only the value asked, read the server's own reason, look before you claim) follows the skills Comfy Org wrote for its own agents: [Comfy-Org/comfy-skills](https://github.com/Comfy-Org/comfy-skills) (MIT) and the guidance of Comfy Agent. The text is Openjammer's own, written for `oj` and this kind.
