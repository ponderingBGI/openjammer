---
name: openjammer-images-api
description: Make or change a picture from an Openjammer patch with an OpenAI-compatible images API, through the picture.openai kind. Use when a patch has or needs a picture.openai node, when asked for a picture with a GPT image model and a key, or when such a job fails.
---

# Pictures with an images API, for agents

`picture.openai` is a worker kind: it sends one request to an OpenAI-compatible images endpoint and gives the patch one picture and a line of text, `said`. It has the same ports as `picture.codex`, so read `skills/picture-codex/SKILL.md` for the loop (add the node, wire `picture` and `said`, check, render, read `said`, look at the PNG). This page says only what differs. The kind's README (`core/kinds/picture.openai/README.md`) lists every input.

Every picture costs the person money. Do not render to "see what happens", and do not change `take` to try again without their word.

## What differs from Codex

- `oj grant picture.openai <patch>` shows the network, the variables `OPENAI_API_KEY`, `OJ_IMAGES_KEY` and `OJ_IMAGES_URL`, and that it sends to OpenAI and costs an attempt. Let the person run it.
- **The keys are the person's.** Never write a key into the patch, a command line you show, or a file. `OPENAI_API_KEY` goes only to `https://api.openai.com/v1`. For another `url` the key is `OJ_IMAGES_KEY`, and only when `url` is the address in `OJ_IMAGES_URL`; else none. Do not set `url` to another address unless the person asked for that service.
- `shape` gets 1024x1024, 1536x1024 or 1024x1536; `16:9` and other proportions are made exactly by `gpt-image-2` (the default) and the nearest size by older models, and `said` says so. `width` and `height` are an exact size that wins over `shape`; leave them at 0 unless the person named a size the model offers.
- Pictures in `image` to `image4` go to the edits endpoint. The GPT image models take four, `dall-e-2` one, `dall-e-3` none. Pictures in still need words.
- `oj make picture.openai prompt="..." --plan` costs nothing and says what would run.

## When it fails

| The line says | Do |
|---|---|
| `set OPENAI_API_KEY to your key` | tell the person; the key is theirs to set |
| `the service wants a key (HTTP 401): set OJ_IMAGES_KEY` | the address is not OpenAI's: the person sets `OJ_IMAGES_KEY` and `OJ_IMAGES_URL` for that service |
| `sent the request on to another address` | the person sets `url` to where the service's API is; no key follows a redirect |
| `the service refused the key` | tell the person; do not try again |
| `no credit (HTTP 429)` | quote it. Do not try again in a loop |
| `the service refused the prompt` | quote its reason. Change the prompt only if the person agrees to what you change |
| `takes no picture in` | use `gpt-image-2`, or unwire the pictures, as the person prefers |
| `cannot reach`, `did not answer in` | say which address; raise `wait` once for a slow service |
