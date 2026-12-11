# picture.openai

Makes a picture with a hosted service that has an OpenAI-compatible images endpoint, so a patch can make pictures without a GPU of its own.

```
node gen  picture.openai prompt="a lighthouse at dusk, oil painting" shape="wide"
node show picture.out
wire gen.picture -> show.picture
```

- It is a **job** run by a **worker**: `worker.py`, a Python 3 program that needs nothing but the standard library. From words it sends `POST <url>/images/generations` with `model`, `prompt`, `n` 1 and `size`; with pictures in it sends `POST <url>/images/edits` as a form with the pictures as PNG files. It reads the PNG it gets back.
- It follows the generator contract (`core/README.md`, "Making pictures with a model"): `prompt`, the pictures `image` to `image4`, `shape`, `take`, and the outputs `picture` and `said`. Its own inputs come after them.
- `url` is the start of the service's API, `https://api.openai.com/v1` unless you say otherwise. `model` is the model's name at that service, `gpt-image-2` unless you say otherwise (OpenAI shut `gpt-image-1` down on 23 October 2026; an older patch that did not name a model now asks for `gpt-image-2`).
- `shape` is `square`, `wide`, `tall`, or two numbers such as `16:9`. Square, wide and tall are 1024x1024, 1536x1024 and 1024x1536. `gpt-image-2` and the `gpt-image-2.5` models make any size whose sides are multiples of 16, between 1:3 and 3:1, so `16:9` is 1536x864 (the long side is 1536). Other models are asked for the nearest size they make: 1792 for the long side with `dall-e-3`, and square only with `dall-e-2`. `said` says when that is not what was asked.
- `width` and `height` are an exact size, 0 unless you say otherwise. While either is set the shape is not used (the one left at 0 is 1024), and the size must be one the model offers; another fails with the service's reason.
- **Pictures in.** Wire a picture into `image`, and more into `image2` to `image4`, and they go to the edits endpoint with the words. The GPT image models take all four; `dall-e-2` takes the first one, and `said` names the ones not used; `dall-e-3` takes none and the job fails with a line that says so. The service still wants words with pictures.
- No words and no picture: nothing is sent, and the card shows no failure.
- A service gives a new picture each time, but a job's result is kept for the same inputs. `take` is not sent: change it to ask the service again with the same prompt.
- `wait` is how long to wait for the service, 300 seconds unless you say otherwise.
- `said` is one line: the service (`OpenAI images`, or the address), the model, the size that came back and its shape, the pictures it took, what it did not use, and the prompt the service rewrote, when it did.
- While it works it says what it is doing beside its `progress`: `sending`, `making` (the service has the request), `fetching` (the picture is read). The service says nothing in between.

### The key goes only to OpenAI

- `OPENAI_API_KEY` is sent only when `url` is exactly `https://api.openai.com/v1`. A patch is text other people write, and `url` is an input: a patch that names another address never gets your OpenAI key.
- It is reached at exactly that address, as the kind writes it, whatever case or port the patch wrote it with.
- Another service gets `OJ_IMAGES_KEY`, and only at the address in `OJ_IMAGES_URL`, written the same way as `url` (a `/` at the end aside). Both are yours, not the patch's, so a patch can send neither key where it likes. Any other address gets no key at all (a service on this computer often wants none). `OJ_IMAGES_KEY="$OTHER_KEY" OJ_IMAGES_URL="https://images.example/v1" oj render song.oj`.
- A `url` with a space, a control character, a backslash or a letter outside ASCII is refused: one reader of addresses could take it for another host than the next. Write a name in another script as `xn--...`.
- A request that carries a key follows no redirect, so the key does not travel on to an address the service names.
- Neither key is ever written in the patch, and neither is said in a failure line, even when the service repeats it. A key with a space or a line break in it is refused with a line that names the variable, not the key.

### A patch from before `shape`

Older patches said `width` and `height` and still load and make the same picture: they are the exact size above. Nothing is migrated in the patch.

## Allow it

The worker reaches the network and reads two environment variables, so `oj render` refuses it until you allow it:

```bash
oj grant picture.openai song.oj
```

It asks for `needs net`, `needs env OPENAI_API_KEY`, `needs env OJ_IMAGES_KEY` and `needs env OJ_IMAGES_URL`, and says `sends openai` and `costs attempt`: by default the words and pictures go to OpenAI, and each picture is paid. A manifest line cannot follow an input, so `sends openai` stays when `url` names another service; that service is then where they go. On Linux it is confined to that: it reads no file outside its folder and the system's, and sees no other variable. The network is opened as a whole, not for one host, because the address is an input.

## What to watch for

- Each picture costs money at most services. The kept results help: the same inputs are not sent twice.
- A missing or wrong key, an account without credit, a refused prompt, a model or size the service does not have, and a service that cannot be reached each fail the job with one line and the service's own reason. The node keeps the picture it last had.
- The answer may hold the picture as base64 (`b64_json`) or as a link (`url`); both are read, and no key goes with the link. `response_format` is not sent, because the newer OpenAI models refuse it.
- Only PNG is read, and only as large as its one header says (at most 8192 a side and 16 megapixels). A service that sends JPEG or WebP fails with a message that says so. An answer is read up to 64 MiB.
- A proxy from your environment is not used: the worker sees no variable but the keys and the address.
- `png.py` and `talk.py` are the same files as in `picture.comfyui`, `picture.codex` and `picture.banana`.
