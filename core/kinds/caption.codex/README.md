# caption.codex

Describe one picture on your own ChatGPT plan. **The photo leaves your
computer.** Codex sends its pixels to OpenAI. For a photo of someone who
did not agree to that, use a local describer or write the caption yourself.

```
node photo picture.file
node words caption.codex trigger="nqzr" subject="horse"
node read  ctl.print
wire photo.picture -> words.image
wire words.caption -> read.text
```

Save that as `horse.oj`. Add a photo, sign in to Codex and allow the worker.
You need Python 3 and the [Codex CLI](https://github.com/openai/codex).

```sh
oj blob add horse.oj field.jpg photo.file
codex login
oj grant caption.codex horse.oj
oj render horse.oj --seconds 1
oj make caption.codex image=@field.jpg subject=horse trigger=nqzr --out words
```

## What goes in and comes back

- Wire one `picture` into `image`. The worker attaches a PNG made from the pixels.
  It leaves the original file, its name and its camera metadata behind.
- With `style=training` (the default), `subject` names the class, such as
  `woman`, `horse` or `saddle`. `trigger` is a made-up word for this one subject.
  Both go to OpenAI. Both start empty. With both set, `caption` starts with
  the trigger and the class, as in “nqzr horse trots past a gate in low
  evening light, seen in profile”. Leave either blank to omit it.
- The caption names what can change between pictures. Leave the horse's
  markings out so the trigger can learn them. Name the bridle so you can
  ask for the horse without it. Check the words before training.
- `style=alt` asks for plain alt text. The worker leaves the two labels out
  of the request.
- `caption` is one plain line, at most 600 characters. `said` names the model
  when known and says when the worker trimmed the line. If Codex replies
  `REFUSED:`, the caption is empty and `said` gives its reason in its own
  words. Check `said` before adding a blank caption to a set.
- Leave `model` empty for Codex to choose, or give a model name.
  `wait` is in seconds, 300 by default. `take` starts at 1. Change it to ask
  again. It stays on this computer, as does `wait`.
- Each new request counts against the plan (`sends openai`, `costs attempt`).
  A kept answer, including a refusal, costs nothing to read. In a served
  patch, press Make or use `make words` to ask.

## What can go wrong

An unwired picture or a style other than `training` or `alt` fails before
Codex starts. A missing program, a missing sign-in (run `codex login`),
a usage limit, a timeout or no answer fails the job with one line.
A failed job keeps the last good outputs.

## What holds the worker

The worker starts `codex exec` in a new, empty folder with `--sandbox read-only`,
`--ignore-user-config`, `--ignore-rules` and `--ephemeral`. It switches off the
shell, image tools, web search, browser, computer use, apps, plugins, hooks,
memories and subagents. No MCP servers from your settings are started.
Codex can still list its own tools and offer its file editor. The editor has
no off switch and is held to Codex's read-only rules.

A hostile picture or label can still fool the model into giving a bad
caption. The instructions are fixed. The labels travel as quoted data
between markers made for that job. The worker never runs an answer or
opens a file it names. It stops a run that reports a tool call. Treat the
caption as untrusted text in whatever reads it next.

On Linux with worker confinement, `needs program codex` opens the installed
program, `needs files write ~/.codex` opens the folder that holds its sign-in,
and `needs net` opens the network. Elsewhere those OS limits may be absent.
`needs env OJ_CODEX` lets you name another command on this computer. Its words
are split as a shell would split them and run without a shell. Use a command
you trust. Stopping the worker ends Codex and removes the scratch folder.
On systems with process groups a keeper does that even if the worker is killed.
On Windows there is no keeper: if the worker itself is killed, Codex may run
until it finishes its turn, and the scratch folder stays in the temp folder.
