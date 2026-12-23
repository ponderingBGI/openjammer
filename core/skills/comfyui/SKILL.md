---
name: openjammer-comfyui
description: Make pictures, video, sound or text with the person's own ComfyUI from an Openjammer patch, through the comfy.* kinds. Use when asked for something a local model makes, when a patch has a comfy.* node, when somebody hands you a ComfyUI workflow file, or when such a job fails.
---

# ComfyUI, for agents

Every workflow the person saved in ComfyUI is a kind, `comfy.<its name>`. Openjammer rebuilds nothing of ComfyUI: the models, the node packs and the work on a workflow stay there. Read `core/SKILL.md` first for patches and `oj`; `core/docs/pictures.md`, "Your ComfyUI workflows as nodes", says how it works.

ComfyUI, its models and its GPU are the person's. You steer the patch. Install, download, start or stop nothing there unless they ask.

## The loop

1. `oj comfyui scan` looks at ComfyUI now and lists the workflows. The add-on has to be on (`oj addon add comfyui`).
2. `oj kinds <patch> --json` and read the ports of the workflow you chose. Each workflow has its own: never guess a name or a range. Under `comfyui`, `choices` has the words an input takes and `missing` the nodes and models their ComfyUI lacks.
3. Try it alone: `oj make comfy.snow-fox prompt="a fox in the snow" --out made`. Or put it in the patch and render:

   ```bash
   oj op song.oj 'node fox comfy.snow-fox prompt="a fox in the snow"'
   oj op song.oj node show picture.out
   oj op song.oj wire fox.picture '->' show.picture
   oj render song.oj --seconds 1 --pictures DIR
   ```

4. Open what came back and look at it, or listen. Only then say what was made.

In a served patch (`oj serve`, the canvas) nothing runs until it is pressed: `oj tell <patch> make <node>`, or Make on the card. An input that changed says `job <node> waiting press` and sends nothing.

## Choose their workflow before you make one

- Look for a saved workflow that does it. The person set it up for their machine, and it is tested.
- A blueprint that comes with ComfyUI (Sharpen, Video Stitch) is a kind too, and good between two workflows.
- When none fits, say so, and what one would need. A workflow file they give you goes in with `oj workflow add song.oj file.json`, saved the ordinary way or exported for the API. ComfyUI has to be open for it.
- Do not write a workflow's nodes from memory. If you have to write one, take the class names and their inputs from the server's `/object_info`.

## Change what is asked, nothing else

- `oj op <patch> set <node>.<input> <value>`, with the person's exact words and numbers.
- What is no socket is changed in ComfyUI: in the app by going inside the node, or by choosing inputs in ComfyUI's App Mode. Say that; do not edit the copy beside the patch.
- `take` 1 is the workflow with the seeds it was saved with. For another picture of the same thing, change `take`.
- The same inputs give the kept result without asking ComfyUI. That is right when nothing changed.
- One node for each variation. Each is kept on its own, so changing one runs no other again.

## When it fails

The reason is one line. Quote it; "it failed" is not a report.

| The line is about | Do |
|---|---|
| no ComfyUI answering | say which address was tried, and ask whether ComfyUI is open. Where it is belongs to this computer (`OJ_COMFYUI`, or `~/.config/openjammer/comfyui`), never to the patch. Do not start one, and do not try again in a loop |
| something missing | name the node or the model. Installing it is the person's step, in ComfyUI |
| `allow it with: oj grant ...` | the workflow came with somebody's patch. The yes is the person's; do not run it for them |
| a value that is not in a list | choose from `choices`, letter for letter |
| a node that failed, with ComfyUI's own words | quote them. Out of memory: a smaller size or a smaller model, and say what you changed |

A workflow whose kind says `costs attempt` calls a paid service: ask before the first run, and do not change `take` to "try again" without their word. After two results that miss the same thing, stop and tell the person what you tried.

## The older kind

`picture.comfyui` runs only for the patches that have it. Do not add one. To move a node over, add the workflow, wire it as the old one was, and take the old one out once the person has seen both.

## Where this comes from

The way of working (ask the live server and never memory, a tested workflow before one of your own, look before you claim) follows the skills Comfy Org wrote for its own agents: [Comfy-Org/comfy-skills](https://github.com/Comfy-Org/comfy-skills) (MIT). The text is Openjammer's own.
