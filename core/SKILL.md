---
name: openjammer-core
description: Build, edit and verify Openjammer patches and kinds with the oj command. Use when asked to make or change a node graph, a patch file (.oj) or a kind (plugin) in the new core.
---

# Openjammer core for agents

A patch is a text file of ops. A kind is a folder of source that `oj` compiles and sandboxes. You edit files and run `oj`; nothing else holds state.

Build the command once: `cd core && cargo build --release`. It is then `core/target/release/oj`.

## The loop

1. `oj kinds <patch> --json` to see every kind, its ports, defaults, ranges and units, with the kinds in the `kinds/` folder beside the patch. Do not guess port names.
2. Write or edit the patch.
3. `oj check <patch>`. It prints every problem at once and names the node and port. Fix all of them.
4. `oj render <patch> --seconds 2 --out out.wav`. Read the line it prints: a peak of 0 means silence. If a kind crashed or hung, the command exits non-zero and names the silenced node. `--bits 16|24|32f`, `--format wav|flac`, `--tail N|auto` and `--song` (play until the transport reaches the end of the song's last clip) write a file for people; a served patch renders the same bytes with `oj tell <patch> render <seconds>|song tail=... bits=... format=...`, kept in `<patch>.blobs/`, while it plays on (`README.md`, "Rendering to a file").

To check numbers instead of sound, add a `ctl.probe` node, wire up to four value outputs into `a` to `d`, and run `oj render <patch> --values out.csv`. It writes one row per reading (`seconds,node,a,b,c,d`), `rate` times a second. To check a text, wire it into a `ctl.print` node: `oj render` prints `<seconds> s  <node>: <text>` each time it changes. To check a colour, put a `colour.split` in front of a probe. To check a picture, wire it into a `picture.out` node and run `oj render <patch> --pictures DIR`: it writes `DIR/<node>.png`, which you can open and look at. `picture.average` in front of a probe gives its brightness as a number.

## A patch that keeps running

`oj serve <patch>` runs a patch in time until it is told to stop. Start it in the background, then talk to it with `oj tell`:

```bash
oj tell song.oj set lp.cutoff 800            # an op; answered with its undo and ok, or why and refused
oj tell song.oj watch lfo.value --listen 1   # prints value lines for a second
oj tell song.oj watch synth.audio --listen 1 # a stream: its peak, then its wave
oj tell song.oj check                        # ok when the files on disk are what runs
oj tell song.oj stop
```

The engine follows the files too: edit the patch or a `kind.rs`, save, and it takes the change over, keeping the state of the nodes that stay. Run `oj tell <patch> check` after such an edit: `refused` with `why` lines means your file is not in use and the patch as it was keeps running. `oj tell` exits non-zero when the answer is `refused`. Watch a node inside a kind made of a patch as `wah/lfo.value`. `oj tell <patch> group group.1 voice osc lp` makes nodes into a kind made of a patch in `kinds/group.1/` beside the patch, with one node `voice` of it in their place (the crossing wires become its ports); `inside group.1 <op>` changes what is inside, and `ungroup voice` takes it apart (`README.md`, "Groups"). `oj tell <patch> pixels <node.port> 64` answers with the picture an output holds, made to fit in 64 pixels, as `<width>x<height>` and base64 of its RGBA bytes. A served patch makes no sound unless it was started with `--play` (the person's sound card, which only they hear) or `--device null --capture FILE.wav`; to measure audio, use `oj render`. `oj tell <patch> audio` says what the device has played and how often it got silence because the engine was late. For a page in a browser, add `--ws 127.0.0.1:0`: the address and the word the page must say are in `<patch>.ws`. With that door open, `oj canvas <patch>` prints a link to the canvas, a page where a person sees the patch run and edits it; your ops show on it as you make them. The link holds the word of the door, so give it only to the person you work for.

## One kind, once: oj make

`oj make <kind> port=value ... --out DIR` runs one kind once with no patch (a kind made of a patch too) and writes its outputs into `DIR` (`<port>.png`, `<port>.txt`). `port=@file` gives a picture from a PNG or JPEG file, upright as its EXIF data says and at most 4096 a side (`image=@photo.jpg` gives a generator a photo as its reference in one step). `--plan` runs nothing and lists the jobs that would run, what each needs, `sends` and `costs`, whether it is allowed and whether a kept result answers it; `--json` prints progress lines and a report; `--takes N` makes N takes. Exit code 0 done, 1 a job or another node failed (nothing is written), 130 stopped (`README.md`, "Making one thing: oj make").

In a served patch a worker's job runs beside the engine: watch `<node>.busy` and `<node>.progress`, or read the `job <node> ...` lines (`waiting`, `started`, `progress <n> <word>`, `done`, `failed`, `stopped`; `waiting missing` when a blob it is made from, such as a photo, has not arrived: nothing runs or costs until it does). Every worker's job (a generator such as `picture.codex`, `costs` line or not: a plan, a cloud's compute or a local GPU are all paid for) runs in a served patch only when pressed: its node says `waiting press` when its inputs change and nothing kept answers them, and `oj tell <patch> make <node>` runs it once, for the inputs it has after what you asked before (answered `making <node> started`, `kept`, `running`, `done`, ...; `done` means its picture is for these inputs already: change `take` for another). `make` works at any node and flows down its wires: `make words` at a text node runs every generator below it once, a generator fed by another one after it. A newer press stops a job still running for older inputs. Jobs in the sandbox (`picture.plasma`) run by themselves. `live <node> on|off` is the person's own choice (the engine then makes the node once its inputs rest); never set it for them. Your edits never spend the person's plan by themselves, and never stop a pressed job either: it runs to its end, then the node says `waiting press` for the new inputs. Press only when the person asked for a picture. A kept result still answers at once with no press. `oj tell <patch> cancel <node>` stops it (bare `stop` ends the engine), `jobs` lists what runs, `results <node>` lists what the node made before, newest first, with its inputs; `pixels <hash>` shows one of those pictures. To go back to a result, set the node's inputs to the `in.<port>=` values with ordinary ops, and for each `via.<port>=<node>.file:blob:<hash>` set that `picture.file` node's `file` to `blob:<hash>`: the kept result answers and nothing runs or costs. `results keep <hash>` keeps a result's picture beside the patch as a PNG blob (everyone hears `kept <blob> <hash>`), for a `picture.file` to start the next picture from.

## Playing notes

A served patch is played through a `keys.in` node (notes from clients) or a `midi.in` node (MIDI controllers, and clients). Wire its `notes` into a kind that plays them, such as `audio.poly`, and its `bend`, `wheel`, `sustain` and `control` value outputs where they are wanted.

```bash
oj tell song.oj note keys on 60 0.8          # heard one latency from now
oj tell song.oj note keys off 60
oj tell song.oj time                         # time <frame heard now> <frames made> <rate>
oj tell song.oj 'note keys on 64 1 at=96000' # on that frame of the patch
oj tell song.oj notes                        # taken, late, waiting, and the MIDI inputs
```

A note is not an op: it changes no file, has no undo and is not merged. A note sounds until its `off` is told, even after `oj tell` has left, so send an `off` for every `on` (or `note <node> off all`). `note <node> bend <-1 to 1>`, `note <node> cc <controller> <0 to 1>` and `note <node> midi <hex bytes>` work too, with `channel=<1 to 16>`. To check what notes do, serve with `--device null --capture FILE.wav` and read the file. MIDI controllers need an `oj` built with `--features midir`; `oj devices` lists them. Do not ask a person to play for a test: send the notes yourself.

A sound card's input comes in through an `audio.in` node (`audio` mono from the card channel `channel`, `stereo` that channel and the next, `peak` and `rms`). Serve with `--input default` (or a name from `oj devices`) to hear it; a sound card needs an `oj` built with `--features cpal` (on Linux the ALSA headers first, as the README says), and without it only `null` and `--input-file` work; to test, use `--input-file IN.wav` with `--device null --capture OUT.wav` (two files: the capture writes over its own), or `oj render <patch> --input-file IN.wav`. Without those it is silent. A person's microphone is theirs: open it only when asked.

`audio.looper` loops what it hears. One pedal does it all: a trigger on `press` records, round after round, each round a layer (one in which nothing sounds is not kept), and the next `press` ends that and plays on; on a stopped loop it plays again, and two within half a second stop it, so one foot switch is enough. Or a trigger for each: `record` (first take, then a layer each time), `stop`, `play`, `undo` (the last layer), `clear`, and `drop` and `back` with a layer's number from 1 (take one away, bring it back); `length` ends the first take by itself, and a `ctl.pulse` wired to `beat`, or the patch's one `ctl.transport` with no wire, makes it start and end on the beat; with that transport the loop also stops and begins again. Its `state` output says what it is doing (0 empty, 1 waiting for the beat, 2 recording, 3 playing, 4 recording a layer, 5 stopped, 6 held), and `kept` which layers there are, a bit for each. To lay a sound file in it, set `layer1` to `layer8` to its `blob:` constant; `take <node> <n>` on a served patch keeps a layer as such a file. The loop is node state and survives edits; to start over, send `clear` rather than deleting the node.

`audio.player` plays a whole song or a loop from the file as the person has it (MP3, FLAC, WAV, AIFF, M4A, Ogg Vorbis, Opus): `oj blob add <patch> song.flac deck.song`. It finds the song's tempo and first downbeat by itself and, with a `ctl.transport` that plays, takes its tempo in its own key and lies on its beats, with no wire. A trigger on `press` starts it on the next bar (`start` 0 now, 1 beat, 2 bar, 3 phrase of 8 bars) and stops it again; `repeat=1` for a loop, `loop` for so many beats going round, `cue`, `speed` and `level` as they say. Use it for a song, a backing track or a drum loop; `audio.sample` is for one short sound a trigger. If it hears the beat wrong, set `bpm` and `first` (seconds). `oj tell <patch> wave <hash>` says what it found. `oj/host/audio.player/README.md` has every port.

`audio.decks` goes from one sound into the next in time: wire each into a row (`in1` to `in8`), the first is in front, and a trigger on `go2` (or on `go` with the row's number) brings row 2 in on the next phrase over `bars` bars, basses swapped half way. Trigger the player's `play` together with it and give both the same `start`. `level1` above 0 keeps row 1 heard beside the others, without its lows. `kinds/audio.decks/README.md` has every port.

## Keeping time

A patch keeps time with one `ctl.transport` node: tempo (`bpm`, with `ramp` beats to glide), meter (`per_bar`, `unit`), `count_in` bars, a loop (`loop`, `loop_from`, `loop_to`, in beats) or a tempo map in `map` (`"tempo 0 120; tempo 16 140 ->; tempo 24 160; meter 0 4/4"`). A beat is a quarter note. It gives `beat`, `bar` and `click` triggers on their exact frames, and `playing`, `position`, `bpm`, `bar_number`, `beat_number` and a `phase` stream. It plays from the first frame unless `autoplay=0`, so a render plays it. `audio.click` is the metronome and needs no wire: an input that says `from=ctl.transport.<output>` in its manifest follows the patch's one transport by itself (with two transports, wire each such input). A kind of yours that wants the beat can say the same on its input.

```bash
oj tell song.oj transport                # what it is doing: transport <node> playing position=... frame=...
oj tell song.oj transport stop           # back to where play started; again for beat 0
oj tell song.oj transport play           # also pause, continue, seek <beats>, seek <beats> at <beat>
oj tell song.oj transport tempo 128 4    # an op: set bpm (and ramp), kept in the patch
oj tell song.oj transport meter 6/8      # also loop <from> <to>, loop off, count <bars>
```

To check timing, render with `audio.click length=0.002` and read where each click starts in the WAV, or wire `position` into a `ctl.probe`. `oj/host/ctl.transport/README.md` has every port.

## Layout

Where nodes are drawn is not part of a patch. After adding nodes, run `oj layout <patch>`: it gives each new node a place in `<patch>.layout` and leaves existing places alone. Notes, boxes and arrows for people are nodes of `draw.text`, `draw.rect`, `draw.arrow` and `draw.ink` in that file, edited with `oj op <patch>.layout ...`. Never put positions in the patch itself.

## Merging

`oj merge <patch> <other patch>` takes the edits of a copy that was changed elsewhere into a patch: the later of two writes to one input wins, a node added on one side survives a deletion on the other, and the changes are put on the end of the patch file as ops. Stored bytes the merged patch names come along from the other copy's `.blobs` folder. It reads `<patch>.log` beside each file; leave those files alone and commit them with the patch. Exit code 1 with "does not compile" means the merge is written and needs one more op to mend it, usually an `unwire`.

Two served copies merge as edits are made with `oj link <patch> <other patch>`, which runs until one engine ends. It also fetches the stored bytes one side lacks from the other. `oj tell <patch> missing` lists what a served patch lacks. While a merge has left a patch that does not compile, `oj tell <patch> check` says so and the engine runs the patch as it last compiled: mend it with one op.

## Editing a patch

Prefer `oj op` for a single change. It refuses an op that would break the patch, leaves the file unchanged when it refuses, and prints the op that undoes the change.

```bash
oj op song.oj node lp audio.lowpass cutoff=800
oj op song.oj wire osc.audio '->' lp.audio
oj op song.oj set lp.cutoff 1200
```

Quote `->` so the shell does not treat it as a redirect.

Writing the file directly is fine for a new patch or a large change. Run `oj check` after.

Ops: `node <id> <kind> [port=value ...]`, `del <id>`, `wire <a.out> -> <b.in>`, `unwire <b.in>`, `set <a.in> <value>`, `unset <a.in>`, `kind <id> <kind>` (swap a node's kind in place; constants and wires the new kind has alike stay, the rest is dropped and said). `#` starts a comment.

Write a value by the type of its port: a number as `0.5`, a colour as `1,0.5,0` or `1,0.5,0,0.8` (red, green, blue, alpha in linear light, no spaces), a text in double quotes as `prompt="a red fox"` (`\"`, `\\` and `\n` inside). In a shell, wrap the whole op in single quotes: `oj op p.oj 'set label.a "good evening"'`.

A `bytes` input (a sample, a saved state, a key map) takes stored bytes named by their hash: `blob:<64 hex digits>:<name>`. Never write the hash yourself and never put bytes in a patch. `oj blob add <patch> <file> <node.port>` keeps the file in `<patch>.blobs/` and sets the input; without the port it prints the constant. `oj blob list <patch>` shows each blob, its size and where it lies; `oj blob check <patch>` fails on missing or damaged ones. A patch whose bytes are missing still runs with that input empty, and `oj render` says so in a `note:` line: do not take a silent render for a broken kind before you read it. Commit `<patch>.blobs/` with the patch. `oj blob gc` deletes files: run it only when asked. `picture.file` gives the picture of a PNG or JPEG kept this way (`oj blob add <patch> photo.jpg photo.file`), turned upright and at most 4096 a side; its `said` says what it read, or why it could not. `audio.sample` plays a WAV kept this way (`examples/kick.oj`), and `audio.convolution` plays a sound through one as an impulse response (`examples/room.oj`; it is 256 frames late, which the engine makes up for). `audio.recorder` records a stream into such bytes (`start`/`stop` triggers or a `gate`, at most `seconds`); its `take` wires straight into `audio.sample.sample`, a served patch keeps each take beside the patch and says `recorded <node> blob:<hash>:<node>.wav <seconds>`, and `oj render --takes DIR` writes them out.

Rules the compiler enforces:

- An input takes one wire. To combine two sources, add a mix node: `audio.mix` for sound, `note.mix` for notes. The app draws such a node as two cables in one socket.
- A wire joins two ports of the same flow (`stream`, `value` or `event`) and the same type. Put a converter kind between them (`audio.envelope` turns a stream into a value). `oj kinds` shows a stream port as `name~`, a number as `name=default`, any other value as `name:type` and an event as `name!type`. A picture or a dotted type of a kind's own cannot be written in a patch: wire one in. Bytes are written only as a `blob:` constant.
- Audio is mono unless a port says otherwise (`oj kinds` shows `audio~2` or `audio~1,2`). Wire mono into stereo or stereo into mono freely: the compiler puts `audio.widen` or `audio.mono` on the wire, and `oj check <patch> --formats` shows what each wire carries. `audio.pan` makes stereo from mono; a render is stereo when an `audio.out` gets a stereo stream.
- No feedback loops.
- You never choose a clock. `oj check <patch> --clocks` shows which clock runs each node: a node with a stream or event port is on the audio clock, a node that only feeds a `ctl.probe` or a `ctl.print` runs at that node's rate, and a node with a text, picture or bytes port and no stream or event port that would otherwise land on the audio clock runs on the main clock, 60 times a second.
- A `set` must be inside the port's range.
- Sound reaches the output only through a node of kind `audio.out`.
- `audio.out` has `volume` (0 to 4) and `mute` inputs, and `peak_left`, `peak_right`, `rms_left`, `rms_right` meter outputs (plain amplitudes, 30 a second): wire them into a `ctl.probe` to check a level, or `watch` them on a served patch.

## Writing a kind

Create `kinds/<id>/` beside your patch with `kind.oj`, `kind.rs` and `README.md` (or `kind.sig` in place of `kind.rs`, below). All three are required and the folder name is the kind id. Copy a shipped kind from `core/kinds/` as a start. A kind beside the patch overrides a shipped kind of the same id.

- `kind.oj` declares ports: `in <name> stream`, `in <name> value default= min= max= unit=` (with `step=1` when it counts, `choices=off,on` for a switch, `choices=up,down,both` when it chooses: the value is the place in the list, from 0), `in <name> value colour default=1,0.5,0`, `in <name> value text default="..."`, `in <name> event note|trigger`, `in <name> value picture`, `in <name> value bytes`, `in <name> value <your.type>`, and the same with `out`. A kind with a text, picture or bytes output has value ports only. A kind with a stream or event port may still take a text, picture or bytes input.
- `kind.rs` defines `pub struct State` and `pub fn process(state: &mut State, p: &Ports)`. Use the generated `IN_<NAME>` and `OUT_<NAME>` constants with `p.input`, `p.output`, `p.value` and `p.set`. `p.frames`, `p.sample_rate` and `p.seconds()` describe the block. On a clock of its own, a node first runs once with `p.frames` at 0, before time starts.
- Channels: a stream port is mono unless `kind.oj` says `formats=2` (stereo) or `formats=1,2` (either; an output can say `formats=as:<input>` to give what that input got). Read `p.channels(IN_X)` and use `p.input_channel(IN_X, n)` and `p.output_channel(OUT_X, n)`; fill every channel of an output.
- Events: `p.events(IN_X)` is the block's events in frame order and `p.emit(OUT_X, event)` adds one (at most 64 per output per block). Build them with `Event::trigger(frame, value)`, `Event::note_on(frame, key, velocity)` and `Event::note_off(frame, key)`; read them with `event.frame`, `event.value()` and `event.note()`. `key_hz(key)` gives a note's frequency. Apply each event on its own frame while you walk the block, as `core/kinds/audio.pluck/kind.rs` does.
- Colour: `p.colour(IN_X)` gives `[red, green, blue, alpha]` and `p.set_colour(OUT_X, [r, g, b, a])` publishes one. Text: `p.text(IN_X)` is a `&str`; publish with `p.set_text(OUT_X, text)` or `p.write(OUT_X, format_args!("{a} {b:.2}"))`. A text output you do not write keeps its last text.
- Pictures: `p.picture(IN_X)` gives `.width`, `.height` and `.pixels` (four sRGB bytes a pixel, rows from the top; empty when nothing is wired). `p.new_picture(OUT_X, width, height)` returns clear pixels to fill. Convert with `srgb_byte(linear)` and `linear_light(byte)`. Other data: `p.bytes(IN_X)` and `p.new_bytes(OUT_X, len)`. Stored bytes count against the kind's memory limit once however many nodes read them; a kind that holds many large samples needs `limit memory`.
- `State` starts as zero bytes. Keep only plain numbers and arrays in it.
- Slow work is a job: add the line `clock job` to `kind.oj`. The kind then runs only when an input changes, may take minutes, starts from a zeroed `State` every time, and its result is kept and reused for the same inputs (`oj render` prints `jobs: N ran, M answered from kept results`). A job has value ports only and gets `busy` and `progress` outputs by itself. Set `OJ_STORE=` (empty) to stop results outliving a run while you are changing a job.
- There is no standard library, no allocation, no files, no network and no clock. `kind.rs` is one file: `mod`, `include!`, `include_str!`, `include_bytes!`, `env!`, `option_env!` and inline assembly are refused, even inside a comment. Helpers available: `sine(turns)`, `abs(x)`, `smoothing(seconds, sample_rate)`, `key_hz(key)`.
- A panic, a run longer than a tenth of a second (ten minutes for a job) or more than 256 MiB of memory stops that node for good; `oj render` reports it with the reason and the patch keeps running. Change the limits with `limit time <seconds>` and `limit memory <mebibytes>` lines in `kind.oj`. A kind whose sound comes out late (look-ahead) says `latency <frames>`, and the engine delays the paths beside it to match.
- A failed node's value outputs keep what they last held and its streams go silent. Say otherwise on the output's line: `fail=zero` for a value that must drop (a gate), `fail=bypass` for an effect's stream output so the sound passes through untouched. A job that fails runs again when its inputs change.

A **written kind** needs no Rust compiler: the folder `kinds/made.<name>/` holds `kind.oj` and `kind.sig`, a program `oj` compiles itself (a `README.md` is welcome, not needed). Its id starts with `made.`. The program runs for each sample; each line is `let <name> = <expression>` or `<output> = <expression>`, and every output is set once. It reads the ports by name (mono streams and numbers; a trigger input is 1 on its frame; a note input through `key(n)`, `gate(n)`, `vel(n)`), names bound above, `sr`, `pi`, `tau`; it has `+ - * / %`, comparisons (1 or 0), `min max clamp abs floor sqrt select(c, a, b) tanh exp sin cos mtof`, and stateful `phasor(hz) sine(hz) noise(seed) onepole(x, hz) smooth(x, s) biquad(x, b0, b1, b2, a1, a2) lowpass|highpass|bandpass(x, hz, q) delay(x, s[, longest]) env(gate, attack, release) prev(name)`. An input and an output of one name: reading gives the input, setting sets the output. Also: `const N = 64` (known when compiled), `var s = 0` then `s = ...` or `s += ...`, `let t = table(N)` (N numbers kept, 0 at first; `t[i]`, `t[i] = x`, `t[i] += x`; the index is floored and wrapped, `t[-1]` is the last), `for i in 0..N { ... }` (bounds numbers or consts, `i` read-only, `{` on the `for` line) and `once { ... }` (runs at the first sample: fill tables there). No stateful call and no output inside a loop or `once`: add up in a var, set the output after. `let var const for in once pi tau sr` are words of the language, never a port's or a binding's name. No event or text outputs, no `limit` lines; at most 64 KiB, 6000 steps a sample (every loop pass counted), 4096 loop passes a sample (nested loops multiply), 500,000 steps in `once`, 262,144 table numbers, expressions 200 deep (split with `let`) and 10 s of delay. `delay` never reaches past its `longest` (1 s); `a % b` is 0 for `b = 0`; `exp` stops at about 3.4e38; a note's gate closes when its key stops on its own channel. Errors name `kind.sig line L, column C`; a served patch's `kinds` answer says the error of the version on disk as `"problem"` beside its `"texts"` hash. See "A kind written in kind.sig" in `core/README.md`.

```
# kinds/made.wobble/kind.sig (kind.oj: in audio stream, in rate value default=2 min=0.1 max=20,
# in depth value default=0.5 min=0 max=1, out audio stream fail=bypass)
let lfo = 0.5 + 0.5 * sine(rate)
audio = lowpass(audio, 200 + 3000 * lfo * depth, 2)
```

```
# kinds/made.blip/kind.sig (kind.oj: in notes event note, out audio stream)
let level = env(gate(notes), 0.005, 0.3) * vel(notes)
audio = tanh(2 * sine(mtof(key(notes)))) * level * 0.5
```

A written kind may be Rust too: `kinds/made.<name>/` with `kind.oj` and `kind.rs`, written as above (a `README.md` is welcome, not needed). It needs the Rust compiler with the wasm32 target, has no crates (one file with the prelude, built with `rustc` alone, no cargo), and gets the same Allow and limits as a `kind.sig`: one run may take 5 ms, and that deadline stops a loop that does not end. Building it may take 30 s. A folder holds `kind.sig` or `kind.rs`, never both.

```
# kinds/made.organ/kind.sig (kind.oj: in notes event note, out audio stream)
const N = 8
let p = phasor(mtof(key(notes)))
var sum = 0
for k in 1..N + 1 { sum += sin(tau * p * k) / k }
audio = sum * env(gate(notes), 0.01, 0.3) * 0.2
```

A multi-tap delay, a wavetable and a 64-tap convolution are under "Loops and tables" in `core/README.md`.

A written kind plays only once the person allowed this version of it with `oj grant <kind> <patch>`; until then it is quiet (dry with `fail=bypass`) and `oj render` says so. Every edit asks again. Do not run `oj grant` for it yourself: tell the person and let them decide. `oj grant --revoke <kind>` takes a grant back.

A job that needs the network, a GPU or a library is a **worker kind**: `kind.oj` gets `clock job`, `worker ./program` (or a program on the path, such as `worker python3 worker.py`) and `needs net [host]`, `needs files read|write <folder or file>` or `needs env <NAME>` lines, and the folder holds the program instead of `kind.rs`. The program reads requests on standard input and answers on standard output; the conversation is described under "Workers" in `core/README.md`. A worker runs only after the person allowed that exact version with `oj grant <kind> <patch>`. Do not run `oj grant` for a kind the person has not asked you to allow: tell them what it needs and let them decide.

To reuse a group of nodes, make a **kind made of a patch**: the folder holds `kind.oj`, `patch.oj` and `README.md`, with no `kind.rs`. Every port line ends in where it leads inside: `in rate value default=0.5 min=0 max=100 -> lfo.rate` (several inputs may follow the arrow) and `out audio stream <- lp.audio`. A number, colour or text input must state `default=`. Nothing is compiled; a node `wah` of the kind becomes the nodes `wah/lfo`, `wah/lp` and so on, which is how `oj check --clocks` and failure reports name them. `core/kinds/audio.sweep` is one to copy.

`oj check` reads only `kind.oj` (and `patch.oj` for a kind made of a patch). `kind.rs` is compiled by `oj build` and `oj render`, which rebuild only the kinds whose files changed and print a compile error with the kind's folder. Run `oj build <patch>` after editing a `kind.rs`: naming the patch includes the `kinds/` folder beside it, which plain `oj build` does not see. `oj build <patch> --out <folder>` also writes there what a page needs to run the patch: `kinds.txt` listing the kinds, `<kind>.oj` for each, `<kind>.wasm` for a built kind and `<kind>.patch.oj` for a kind made of a patch (see "Running kinds in a page" in the README).

A patch can pin its kinds: `oj pin <patch>` writes `<patch>.pins`, and a pinned kind that changed does not run until it is pinned again. When you edit a kind of a pinned patch on purpose, run `oj pin <patch>` after the edit and say so. When `oj` reports a kind that is "not the version this patch was pinned to" and you did not change it, stop and tell the person: do not pin over it. If `oj` says the trust mode is `locked`, pinning and granting are not yours to do there.

A patch with a `<patch>.frozen` folder runs the kinds in it, built, and not the ones you edit: an edit to a kind changes nothing there until `oj freeze <patch>` is run again. Freeze again only when the person wants the edit in the frozen patch, and say so. Freezing also copies the stored bytes that lie only in the shared folder into `<patch>.blobs`. `oj thaw <patch>` removes the folder; do not thaw a patch someone froze without asking.

A **plugin** (CLAP) is a kind too, named `clap.<plugin id>`. `oj plugins install <file>` puts a downloaded one in the person's own plugin folder (it is native code: only when they asked for it), and `oj plugins scan` finds the installed ones in the standard folders (repeat `--dir` to scan only the folders named, and know that a scan forgets the plugins it does not find) and `oj plugins` lists them with their ports: `audio` in and out, `notes` for an instrument, `state` (the plugin's own saved settings, a blob) and one value input per parameter. Use one like any kind: `node verb clap.com.example.reverb`, connect `audio`, set its parameters. A plugin runs in the open trust mode; in the cautious mode only once the person allowed its file with `oj grant <kind>` (do not run that yourself: it is their decision) and only in a confined host, and never in the locked mode. A confined host (Linux 6.2 or newer) reads only the system's libraries and settings, the plugin's own folder (so a file kept beside a plugin is readable to it), the host program and the X authority cookie, writes only a scratch folder of its own, and opens no network socket, only local ones; in the open mode a host runs unconfined where the system cannot confine it or `OJ_PLUGINS_UNCONFINED=1` is set, and then it can. `plugins` in `oj serve` says `confined=yes|no` for each node. When the host of a plugin stops, `oj render` reports the node as stopped and the rest of the patch keeps playing; in `oj serve`, `restart <node>` starts it again and what a person changes in the plugin's own window is kept in the patch by itself (`save <node>` keeps it at once). A plugin missing on this machine shows as `(plugin missing here: ...)` in `oj kinds` and passes its sound through: say so rather than replacing it. Set `ramp=1` on a plugin node for smooth automation inside a block. A plugin with more than 128 parameters has the rest in the text input `more` (`more="level_150=0.5; drive=0.2"`); in `oj serve`, `params <node>` lists them, `expose <node> <name>` makes one a port and `hide <node> <port>` gives it back. `editor-open <node>` opens the plugin's own window (again on an open one brings it forward); what a person changes there arrives as ops. In `oj serve`, `scan` looks for plugins while the patch plays on and ends with a `scanned` line; `scan retry <file>` probes again a file it left out.

## Add-ons

The app offers only the kinds of the add-ons that are on, and finds the others by name. A patch plays the same either way, so never add one to make a patch work. Add one when the person wants it at hand in the app (`oj addon add soundfonts`), and say that you did.

```bash
oj addons                               # which there are, and which are on
oj tell song.oj addons                  # the same as JSON lines: "kinds", "opens", "on"
oj tell song.oj addon add soundfonts    # or remove; ok, and every open app is told
```

A served patch's `scan` looks only for plugins whose add-on (`clap`, `vst3`, `au`) is on. When you add a shipped kind, put a `kind <id>` line in one `core/addons/<id>/addon.oj`.

## Where things are

| Path | Edit it? |
|---|---|
| your patch and the `kinds/` folder beside it | yes |
| `<patch>.blobs/` | only through `oj blob`; never edit a file in it |
| `~/.config/openjammer/kinds` | yes, for kinds shared by all your patches |
| `core/kinds` | only when changing a shipped kind for everyone |
| `core/kinds/.cache`, `core/target` | never, they are build output |
| `<patch>.plugins/`, `~/.cache/openjammer/plugins` | never, `oj plugins scan` and `oj` write them |

## Not available yet

For pictures, video, sound or text made by a model on the person's own machine, use their ComfyUI: each workflow they saved there is a kind, `comfy.<name>`. Read `skills/comfyui/SKILL.md` first. To make a picture from a text without it, use `picture.codex` (Codex on the person's ChatGPT plan, signed in with `codex login`; pictures in `image` to `image4`, `shape`, `take`), `picture.banana` (the Antigravity CLI `agy` on the person's Google AI plan, signed in by running `agy` once; the same ports) or `picture.openai` (an OpenAI-compatible images endpoint; the same ports, the key in `OPENAI_API_KEY` for OpenAI's own address only, `OJ_IMAGES_KEY` for the one address in `OJ_IMAGES_URL`). All are workers: the person allows each with `oj grant`. Their READMEs list the inputs. Before you use `picture.codex`, read `skills/picture-codex/SKILL.md`. Before you use `picture.banana`, read `skills/picture-banana/SKILL.md`. Before you use `picture.openai`, read `skills/picture-openai/SKILL.md`.

MIDI output, reading video files (and picture files in a page), VST3 hosting, plugin editors inside the canvas (they float in their own window) and hardware drivers are designed but not built. Say so when a task needs one; do not fake it with a workaround.
