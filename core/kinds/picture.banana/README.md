# picture.banana

Makes a picture with the image tool of the Antigravity CLI (`agy`), Google's command-line agent, on your own Google AI plan. There is no key and no price per picture: each picture counts against your plan's limits.

```
node gen  picture.banana prompt="a lighthouse at dusk, gouache" shape="wide"
node show picture.out
wire gen.picture -> show.picture
```

- It is a **job** run by a **worker**: `worker.py`, a Python 3 program that needs nothing but the standard library. It starts `agy -p` in an empty scratch folder and asks its built-in subagent `image-generator` for one picture. A picture takes about 25 to 60 seconds.
- It follows the generator contract (`core/README.md`, "Making pictures with a model"): `prompt`, the pictures `image` to `image4`, `shape`, `take`, and the outputs `picture` and `said`.
- **The picture's model is Google's choice.** The tool has no model setting and does not say which model made the picture. `model` is the model of the agent that calls the tool (`gemini-4-neon-low` unless you say otherwise; `agy models` lists them). A name agy does not know fails with the names it knows.
- **Pictures in.** Wire a picture into `image` and the tool starts from it or follows it, as the prompt says. `image2` to `image4` are more references. They are handed over as PNG files in the scratch folder.
- `shape` is `square`, `wide` (3:2), `tall` (2:3), or two numbers. The tool makes 1:1, 2:3, 3:2, 3:4, 4:3, 9:16 and 16:9, so other numbers get the nearest one. `said` says what was asked and what the tool was asked for.
- `take` is not sent. Change it to ask again with the same prompt: the same inputs give the kept picture.
- `wait` is how long to wait for agy, 300 seconds unless you say otherwise.
- The tool saves a JPEG (1024x1024 for a square). `jpeg.py` reads it, in plain Python: baseline and progressive JPEG, any colour sampling, restart markers. A PNG is read too.

## Sign in and allow it

Install the Antigravity CLI, sign in once in a terminal, then allow the kind:

```bash
agy            # once: sign in with your Google account
oj grant picture.banana song.oj
```

It asks for `needs net`, `needs program agy`, `needs files read ~/.gemini/antigravity-cli/antigravity-oauth-token` and `needs env OJ_AGY`. On Linux it is confined to that: it starts `agy` from your path and reads the folder agy was installed in, reads the one file that holds your sign-in, and reaches the network. It writes no file of yours.

agy runs with a home folder of its own in the scratch folder, which holds a copy of that sign-in and nothing else. So it reads none of your agy settings, MCP servers, plugins, hooks or skills, and what it writes (its conversation, the picture) is removed with the scratch folder.

`OJ_AGY` is a command to run instead of `agy`, split like a shell would but run without one. Under the confinement it must still be a program the kind may start. A command that needs more, such as a wrapper that fetches the sign-in, needs a copy of the kind with more `needs` lines.

## What agy may do

Your prompt is text other people may have written, so agy is held to making one picture:

- The prompt goes to agy between two lines with a word made for each job, and the instruction says it is a description and nothing else.
- agy runs with `--sandbox` (its commands restricted), `--disable-slash-commands`, and settings for this session only that refuse every tool but the image subagent (`run_command(*)`, `write_file(*)`, `read_file(*)`, `search_web(*)` and the others) and any file outside the scratch folder. A tool that would ask for permission is refused, since nobody can be asked. A run that tries one stops without a picture and says so.
- Only a picture saved in agy's own `brain` folder for this run is read. A path to anything else is ignored.
- A hostile prompt can still change the picture, make agy refuse, spend your plan's limits, and put words into `said`.

## What to watch for

- Not signed in, a limit reached, a model agy does not know, a refusal by the service (its own words), no picture, and agy not installed each fail the job with one line that says what to do. The node keeps the picture it last had.
- If your sign-in is not in `~/.gemini/antigravity-cli/antigravity-oauth-token` (agy may keep it in the system's key store on some computers), the kind says agy is not signed in.
- `png.py` and `talk.py` are the same files as in `picture.comfyui`, `picture.openai` and `picture.codex`.
