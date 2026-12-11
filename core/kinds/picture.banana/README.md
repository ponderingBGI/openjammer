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
- While it works it says what it is doing beside its `progress`, in the words `picture.codex` uses: `starting`, `asking` (agy has begun), `making` (the image subagent is at work), `fetching` (the picture is read).
- Its manifest says `sends google` (the prompt and the reference pictures go to Google, through agy) and `costs attempt` (each picture counts against your plan's limit). `oj grant`, `oj kinds --json` and `oj make --plan` show both.
- **Stopping it.** A served patch's `cancel <node>`, a Ctrl-C in `oj make`, or new inputs while it works end the worker with SIGTERM. The worker then ends agy and everything agy started (they run in a session of their own) and removes the scratch folder with the copy of your sign-in before it goes, so agy does not go on making a picture nobody waits for. A stop that comes while agy is being started waits until it has started, then ends it the same way. Should the worker be killed outright (a second Ctrl-C, or the engine and the worker both killed), a small keeper process the worker started beside agy, outside both process groups, kills agy and everything it started and removes the scratch folder.
- The tool saves a JPEG (1024x1024 for a square). `jpeg.py` reads it, in plain Python: baseline and progressive JPEG, any colour sampling, restart markers. A PNG is read too. A damaged or hostile file fails with one line: at most 20 MB, 8192 pixels a side and 16 megapixels, a limited number of tables and scans, and 60 seconds to decode.

## Sign in and allow it

Install the Antigravity CLI, sign in once in a terminal, then allow the kind:

```bash
agy            # once: sign in with your Google account
oj grant picture.banana song.oj
```

It asks for `needs net`, `needs program agy`, `needs files read ~/.gemini/antigravity-cli/antigravity-oauth-token` and `needs env OJ_AGY`, and says `sends google` and `costs attempt`. On Linux it is confined to that: it starts `agy` from your path and reads the folder agy was installed in, reads the one file that holds your sign-in, and reaches the network. It writes no file of yours.

agy runs with a home folder of its own in the scratch folder, which holds a copy of that sign-in and nothing else (the folders are yours only, `0700`, the copy `0600`). So it reads none of your agy settings, MCP servers, plugins, hooks or skills, and what it writes (its conversation, the picture) is removed with the scratch folder when the job ends, however it ends: done, failed, out of time, stopped, or the engine ending the worker. Neither a failure line nor `said` ever holds your sign-in: whatever agy prints, it is taken out first.

`OJ_AGY` is a command to run instead of `agy`, split like a shell would but run without one. Under the confinement it must still be a program the kind may start. A command that needs more, such as a wrapper that fetches the sign-in, needs a copy of the kind with more `needs` lines.

## What agy may do

Your prompt is text other people may have written. What holds agy, and what does not:

- **Settings on agy's command line**, for this session only, which a prompt cannot change: every tool of agy's but the image subagent is refused (`run_command(*)`, `write_file(*)`, `read_file(*)`, `search_web(*)` and the others), and so is any file outside the scratch folder (`allowNonWorkspaceAccess: false`). A tool that would ask for permission is refused too, since nobody can be asked. Also `--sandbox` (its commands restricted) and `--disable-slash-commands`.
- **A tool the list does not name**, which a newer agy may have, is not refused by those settings. The worker watches agy's events: a step that uses any tool but the image subagent, its image tool and its report stops agy at once and fails the job. That is after the step began.
- **The home folder** of its own, above: none of your agy settings, MCP servers or hooks are loaded.
- **Landlock, where the system has it** (Linux 6.2 or newer): agy runs inside the worker's confinement, so whatever it does can write only the scratch folder, read only what the worker reads, and start no program the kind did not name.
- **The prompt** goes to agy between two lines with a word made for each job, and the instruction says it is a description. That is a request to the model, not a lock: the items above are the locks.
- Only a picture saved in agy's own `brain` folder for this run is read, opened without following a link. A path to anything else is ignored.
- When the job ends, by its `wait`, by `cancel`, by new inputs, or because the engine ends the worker, agy and everything it started are ended with it.
- A hostile prompt can still change the picture, make agy refuse or stop, spend your plan's limits, and put words into `said`.

## What to watch for

- Not signed in, a limit reached, a model agy does not know, a refusal by the service (its own words), no picture, and agy not installed each fail the job with one line that says what to do. The node keeps the picture it last had.
- If your sign-in is not in `~/.gemini/antigravity-cli/antigravity-oauth-token` (agy may keep it in the system's key store on some computers), the kind says agy is not signed in.
- `png.py` and `talk.py` are the same files as in `picture.comfyui`, `picture.openai` and `picture.codex`, and `group.py` (the program it starts, in a process group of its own with a keeper for when the worker is killed, the progress line with its word, and the failure line) the same as in `picture.codex`.
