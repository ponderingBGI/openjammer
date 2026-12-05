# picture.comfyui

Makes a picture with a [ComfyUI](https://github.com/comfyanonymous/ComfyUI) server: from a text, or from a picture and a text. The server can be on this computer or on another one with a GPU.

```
node gen  picture.comfyui prompt="a lighthouse at dusk, oil painting" checkpoint="v1-5-pruned-emaonly.safetensors" seed=7
node show picture.out
wire gen.picture -> show.picture
```

- It is a **job** run by a **worker**: `worker.py`, a Python 3 program that needs nothing but the standard library. It sends the job to the server, waits for it and reads the PNG it gets back.
- `prompt` is what to make and `negative` what to keep out. `seed`, `steps` and `cfg` go to the sampler. `width` and `height` are rounded down to a multiple of 8, as Stable Diffusion works in blocks of 8 pixels.
- `checkpoint` is a model file in the server's `models/checkpoints` folder. Leave it empty and the job fails with a list of the ones the server has.
- `server` is the server's address, `127.0.0.1:8188` unless you say otherwise. `http://` is added when no scheme is given; `https://host` works too.
- **A picture in.** Wire a picture into `image` and it is uploaded to the server and changed by the prompt instead of made from noise. `strength` says how much: 0 keeps the picture, 1 makes a new one. `width` and `height` are then those of the picture.
- `wait` is how long to wait for the server, 600 seconds unless you say otherwise. A job that takes longer is taken off the server's queue and fails.
- The same inputs give the kept result, without asking the server again. The server is not part of the inputs: if you change its models, change the `seed` or the `checkpoint` to make a new picture.

## Allow it

The worker reaches the network, so `oj render` refuses it until you allow it:

```bash
oj grant picture.comfyui song.oj
```

It asks for `needs net` and nothing else: no files outside its folder and no environment variables. On Linux it is confined to that. The network is opened as a whole, not for one host.

## Your own workflow

A workflow is ComfyUI's graph of nodes as JSON. The two shipped ones are in `workflows/`: `txt2img.json`, used when no picture is wired, and `img2img.json`, used when one is. To use your own:

1. In ComfyUI, build the workflow and save it with **Export (API)** in the workflow menu. Older versions call it **Save (API Format)** and show it once the dev mode options are on in the settings. A workflow saved the ordinary way is not in the API format and is refused.
2. In the JSON, replace each value the patch should set with its name and a `$` in front, as a text: `"seed": "$seed"`, `"text": "$prompt"`. The names are `$prompt`, `$negative`, `$checkpoint`, `$seed`, `$steps`, `$cfg`, `$width`, `$height`, `$strength` and `$image` (the name of the uploaded picture, for a `LoadImage` node). Any other value starting with `$` is refused, so a typing error does not go to the server.
3. Copy this kind's folder to `kinds/picture.comfyui/` beside your patch, put the file in its `workflows/` folder, and set `workflow` to its name without `.json`: `workflow="upscale"`.
4. Run `oj grant picture.comfyui song.oj` again. The workflow is part of the kind, so the yes covers exactly that file, and a changed workflow gives new results instead of kept ones.

The picture that comes out is the first one a `SaveImage` node saved, by node number, or else the first one a `PreviewImage` showed.

## What to watch for

- The checkpoint is checked before the job is sent, with the list from `/object_info`. A server that does not say is sent the job anyway, and ComfyUI's own reason comes back if it refuses.
- A server that cannot be reached, a workflow ComfyUI refuses, an error in a node and a picture that is not a PNG all fail the job with ComfyUI's reason. The node keeps the picture it last had.
- Progress is coarse: 0.1 when the job is sent, 0.3 when the server starts it, 0.9 when the picture is fetched. ComfyUI only says more over a WebSocket.
- The PNG reader handles 8 and 16 bits a channel, grey, RGB, palette and alpha, and no interlacing. ComfyUI writes 8-bit RGB.
- `png.py` and `talk.py` are the same files as in `picture.openai`.
