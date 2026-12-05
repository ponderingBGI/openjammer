# picture.openai

Makes a picture with a hosted service that has an OpenAI-compatible images endpoint, so a patch can make pictures without a GPU of its own.

```
node gen  picture.openai prompt="a lighthouse at dusk, oil painting"
node show picture.out
wire gen.picture -> show.picture
```

- It is a **job** run by a **worker**: `worker.py`, a Python 3 program that needs nothing but the standard library. It sends `POST <url>/images/generations` with `model`, `prompt`, `n` 1 and `size` as `<width>x<height>`, and reads the PNG it gets back.
- The key is read from the environment variable `OPENAI_API_KEY` and never written in the patch. For another service, give its key in that name for the run: `OPENAI_API_KEY="$OTHER_KEY" oj render song.oj`.
- `url` is the start of the service's API, `https://api.openai.com/v1` unless you say otherwise. `model` is the model's name at that service, `gpt-image-1` unless you say otherwise.
- `width` and `height` must be a size the model offers. For `gpt-image-1` that is 1024x1024, 1536x1024 or 1024x1536; another size fails with the service's reason.
- A service gives a new picture each time, but a job's result is kept for the same inputs. `take` is not sent: change it to ask the service again with the same prompt.
- `wait` is how long to wait for the service, 300 seconds unless you say otherwise.

## Allow it

The worker reaches the network and reads one environment variable, so `oj render` refuses it until you allow it:

```bash
oj grant picture.openai song.oj
```

It asks for `needs net` and `needs env OPENAI_API_KEY`. On Linux it is confined to that: it reads no file outside its folder and the system's, and sees no other variable. The network is opened as a whole, not for one host, because the address is an input.

## What to watch for

- Each picture costs money at most services. The kept results help: the same inputs are not sent twice.
- A wrong key, an account without credit, a model or size the service does not have, and a service that cannot be reached all fail the job with the service's reason. The node keeps the picture it last had.
- The answer may hold the picture as base64 (`b64_json`) or as a link (`url`); both are read. `response_format` is not sent, because the newer OpenAI models refuse it.
- Only PNG is read. A service that sends JPEG or WebP fails with a message that says so.
- A proxy from your environment is not used: the worker sees no variable but the key.
- `png.py` and `talk.py` are the same files as in `picture.comfyui`.
