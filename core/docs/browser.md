# In the browser

`oj-web` is the core as one WebAssembly module of about 1.7 MB (620 KB compressed) with no imports: a page loads it, holds a patch in it and runs it without any server. What reads sound files is a module of its own, `oj-web-files` (1.4 MB, 470 KB compressed), so that a page plays before it is here.

```bash
cargo build --release -p oj-web -p oj-web-files --target wasm32-unknown-unknown   # target/wasm32-unknown-unknown/release/oj_web.wasm, oj_web_files.wasm
```

A page talks to it in the lines of the socket, so a canvas speaks one language whether the patch is held by an engine on the computer or by the module in the page. It writes a request, calls `oj_say` and reads the answer:

```js
const { instance } = await WebAssembly.instantiateStreaming(fetch("oj_web.wasm"), {});
const wasm = instance.exports;
function say(text) {
  const request = new TextEncoder().encode(text);
  // Ask for the place first: the memory may grow, and then its buffer is a new one.
  const at = wasm.oj_request(request.length);
  new Uint8Array(wasm.memory.buffer, at, request.length).set(request);
  const length = wasm.oj_say(Date.now());
  return new TextDecoder().decode(new Uint8Array(wasm.memory.buffer, wasm.oj_answer(), length));
}
say("kind\n" + manifestText);        // once for each kind: the text of its kind.oj
say("load\n" + patchText);           // "ok", or "why ..." lines and "refused"
say("set lp.cutoff 800");            // "undo unset lp.cutoff\nok"
say("layout tidy");                  // a place for every node
```

| Request | Answer |
|---|---|
| `kind`, with a manifest after the first line | the kind is known from now on |
| `load`, with a patch after the first line | the patch is this one |
| an op | `undo <op>` lines, and with a peer name a `stamped <line>` (`layout stamped <line>` for an op of the layout, as `oj serve` says it) |
| `patch`, `check` | the patch as `is <op>` lines; `ok` when it compiles |
| `kinds` | a `kind <json>` line for each kind known, as `oj serve` says them, without where it lies, whether it was shipped or its add-on, nor what `oj serve` says of a written kind (`"written"`, `"allowed"`, `"texts"`, `"problem"`): a page runs only the modules built for it |
| `peer <name>` | ops are stamped from now on, and what is loaded is stamped now |
| `merge`, with stamped ops after the first line (each may start with `stamped ` or `layout stamped `) | `op <op>` for each change, and `problem <reason>` lines if the patch does not compile now |
| `log` | every stamped op as a `stamped <line>` |
| `layout` before `load`, an op, `patch`, `check`, `merge`, `log` or `tidy` | the same for the layout, which lists as `at <op>` lines |
| `ops <op>; <op>; ...`, `group`, `ungroup`, `inside <kind>` and a change inside, as `oj serve` takes them | what `oj serve` answers; also, since no one else tells or writes it, what it would tell every client (`op`, `layout`, `inside`, `kinds changed`, `problem`), and what to keep (`stamped`, `layout stamped`, `own`) |
| `own` | the kinds of the project (its groups), as `own <kind>` and `own <kind> <change>` lines that make them from nothing |
| `own load`, with those lines after the first line (without `own `) | the kinds they name are these, the others stay; `own` lines for those that changed, and a `problem` for a line that cannot be taken |
| `own only`, with those lines after the first line | as `own load`, and the kinds they do not name go |

- **Two pages merge live.** Each says `peer <name>` and sends the other the `stamped` lines it is answered with, over any connection; the other says `merge` with them. Both then hold the same patch, by the rules of [merging](patch.md#merging-two-copies). A page that kept a log says `peer`, then `merge` with the log, and does not `load`.
- A merge may leave a patch that does not compile. It is still taken, the answer says the problems, and such a patch takes any op that applies until it compiles again.
## Running kinds in a page

A kind is a WebAssembly module of its own, and the core imports nothing, so it cannot call one. The page does. `oj build song.oj --out web/kinds` fills a folder with what the page needs: `kinds.txt` with the id of every kind on a line, for every kind its `<kind>.oj`, for a built kind its `<kind>.wasm` (a `kind.sig` kind's too, compiled by `oj`; a written kind's only once it is allowed on the computer that builds), and for a kind made of a patch its `<kind>.patch.oj`. It refuses a folder where one of these would be the patch itself.

```js
const kinds = [];                    // the exports of each kind's module, by the number the core gives it
const text = async (file) => { const got = await fetch(`kinds/${file}`); return got.ok ? got.text() : null; };
async function kind(id) {
  say("kind\n" + await text(`${id}.oj`));
  const inside = await text(`${id}.patch.oj`);                 // a kind made of a patch
  if (inside !== null) return say(`inside ${id}\n${inside}`);
  const file = await fetch(`kinds/${id}.wasm`);
  if (!file.ok) return;                                         // a host kind such as audio.out
  const { instance } = await WebAssembly.instantiateStreaming(file, {});
  const { memory, oj_state_bytes } = instance.exports;
  const answer = say(`module ${id} ${memory.buffer.byteLength} ${oj_state_bytes()}`);   // "module 3\nok"
  kinds[Number(answer.split(/\s/)[1])] = instance.exports;
}

for (const id of (await text("kinds.txt")).split("\n").filter(Boolean)) await kind(id);
say("load\n" + patchText);
say("run 48000");                    // the loaded patch runs from now on, at this sample rate

// One block of sound, at most 128 frames, and every tick of another clock that falls inside it.
// `input` is what a microphone took meanwhile, frame by frame (leave it out for silence).
function block(frames, input, channels) {
  if (input) new Float32Array(wasm.memory.buffer, wasm.oj_input(channels), frames * channels).set(input);
  wasm.oj_run(frames);
  for (let at; (at = wasm.oj_next()); ) {
    const [what, k, a, b, len] = new Uint32Array(wasm.memory.buffer, at, 5);
    const rate = new Float32Array(wasm.memory.buffer, at + 20, 1)[0];
    const { memory, oj_process } = kinds[k];
    try {
      if (what === 2) { oj_process(a, b, len, rate); continue; }           // run a node
      const had = memory.buffer.byteLength;
      const short = a + len - had;
      if (short > 0 && what === 3) { wasm.oj_failed(3); continue; }        // bytes that are not there
      if (short > 0) memory.grow(Math.ceil(short / 65536));
      const theirs = new Uint8Array(memory.buffer, a, len);
      if (what === 4) { theirs.fill(0, 0, Math.max(0, had - a)); continue; } // a clean state; new memory is zeros
      const mine = new Uint8Array(wasm.memory.buffer, b, len);
      if (what === 1) theirs.set(mine);                                    // into the kind
      else mine.set(theirs);                                               // out of the kind
    } catch {
      wasm.oj_failed(what === 2 ? 1 : 2);                                  // the kind failed, or no memory
    }
  }
  return new Float32Array(wasm.memory.buffer, wasm.oj_heard(), wasm.oj_heard_len()).slice();
}
```

`block` returns what the `audio.out` nodes were given, held under full scale as for a card: for each frame one sample per channel. What `oj_input` was given is heard by every `audio.in` in the block that follows, and in no other. Everything else is decided in the core, by the code the `oj` host runs: where a node's inputs and outputs lie in its kind's memory, how what a kind wrote is checked, and when each clock ticks. But for that ceiling a page plays the shipped examples to exactly the samples `oj render` gives; a test holds it to that.

| Request | Answer |
|---|---|
| `inside <kind>`, with a patch after the first line | the kind made of a patch holds this patch |
| `module <kind> <bytes of its memory> <bytes of a node's state>` | `module <number>`: the page keeps the instance under it |
| `run <sample rate>` | the patch runs from now on; an edit is taken in at the next block |
| `run <sample rate> sound\|pictures` | the same for one of two engines that share a patch, see [pictures beside the sound](#pictures-beside-the-sound) |
| `told` | what happened since it was last asked: `print <node> <text>` and `failed <reason>` lines, the newest 1,000 |
| `watch <node>.<port>` | `value <port> <what the output holds or carries now>`, written as [a served patch says it](service.md). A stream or an event output is followed from the first `watch` on, and let go when it is not asked for in two seconds of sound |
| `tap <node>.<port>`, `tap <node>.<port> <frame>` | every sample of a stream from that frame on, as [a served patch gives it](service.md) |
| `pixels <node>` or `pixels <node>.<port>` | `pixels <what> <width>x<height>`, and the pixels are at `oj_pixels()`: the picture a `picture.out` node last read, or the one an output holds now; `pixels <what> elsewhere` when the other engine makes it |
| `pixels <what> since <number>` | the same with a number after the size that tells this picture from others, or `pixels <what> same` while it is still the one of that number |
| `photo` | a file a `picture.file` reads that is not decoded yet, at `oj_bytes()`; no bytes when there is none |
| `photo <width> <height> <words>`, with the pixels after the first line, or `photo unreadable`, with why | the picture of the file asked for last; the words are what the node's `said` gives |
| `blob <hash>`, with the bytes after the first line | the bytes a `blob:` constant names. They are checked against the hash and answered `ok`, or `refused` when they are not those bytes. `blob <hash> checked` says the page has checked them itself and they are taken as they are: hashing 16 MB in the module takes over a tenth of a second, so a page does it off its audio thread |
| `blob <hash> <size> <offset>`, with some of the bytes after the first line | the same a piece at a time, in order from 0. The last piece checks them all, and until then nothing reads them |
| `made <node> <hash>` | the sound the node made is kept under this hash, see [sound made in a page](#sound-made-in-a-page). Once something reads it from the node, `told` says `missing take:<hash>` and `blob` gives its bytes |
| `missing` | `missing blob:<hash>[:name]` for each blob the patch names whose bytes the page has not given, and `missing wave:<hash>` for each song a player plays that it has not been given read, see [songs](#songs) |

- An edit that leaves a patch that does not compile is not run: the patch as it was keeps running, as with a served engine.
- A node whose kind has no module in the page, or is run by a worker program, does what its kind does on failure, and `told` says so once. Load the module and it runs.
- A kind that fails is silenced and the rest runs on. Its node stays silent through later edits, until the page loads the kind's module anew or says `run` again. A job runs when its inputs change; the page keeps no results between sessions.
- A module is used for the `kind.oj` it was loaded with. Say another `kind.oj` for it and its nodes are silent, and said so, until the module is loaded again. Loading a module, like `oj_run`, lets go of a block that is under way.
- A page cannot stop a kind that runs on, and a kind may grow its own memory as far as the browser lets it. `limit memory` holds for what the core asks of a kind's memory, and `limit time` does not hold. Run the core and the kinds in a worker thread of the page, which the page can end, when the kinds are not yours.
- A `picture.out` keeps the last picture it read, at its own rate, as the host does. `pixels <node>` holds it for the page: `oj_pixels()` is where its pixels are and `oj_pixels_len()` how many bytes, four a pixel as a canvas takes them, until the next `pixels` request. A picture that was never made is `0x0`. Draw it:

  ```js
  function show(node, canvas) {
    const [, , size] = say(`pixels ${node}`).split("\n")[0].split(" ");   // "pixels show 160x90"
    const [width, height] = size.split("x").map(Number);
    if (!width || !height) return;
    const pixels = new Uint8ClampedArray(wasm.memory.buffer, wasm.oj_pixels(), wasm.oj_pixels_len());
    Object.assign(canvas, { width, height });
    canvas.getContext("2d").putImageData(new ImageData(pixels.slice(), width, height), 0, 0);
  }
  ```

- `ctl.probe` says nothing by itself in a page: `watch` what is wired into it.
- The engine copies and checks every byte of a blob, about 4 ms for a megabyte. While it plays, give a longer one with `blob <hash> <size> <offset>`, a piece of 64 KB after each block, so that no block waits for it.
- A page gives the bytes of a blob itself, from wherever it got them (`oj blob` files, a fetch from an engine, a file the person dropped). The body of `blob <hash>` is bytes, not text, so it is written into the request as it is. Until the page gives them, the input is empty and `told` says `missing blob:<hash>` once.

  ```js
  function give(hash, bytes) {                       // bytes: a Uint8Array
    const head = new TextEncoder().encode(`blob ${hash}\n`);
    const at = wasm.oj_request(head.length + bytes.length);
    const room = new Uint8Array(wasm.memory.buffer, at, head.length + bytes.length);
    room.set(head);
    room.set(bytes, head.length);
    const length = wasm.oj_say(Date.now());          // "ok", or "why ..." and "refused"
    return new TextDecoder().decode(new Uint8Array(wasm.memory.buffer, wasm.oj_answer(), length));
  }
  ```

## Songs

An `audio.player` plays a file of many megabytes, which takes longer to decode than a block of sound lasts. So the engine that sounds is never given the file: it says `missing wave:<hash>` once in `told`, and `oj-web-files` in a worker reads it. It is spoken to as the engine is, and `oj_say` takes no time. It decodes a sound of the song too: `sound <hash>` with the file after the first line ([its requests](../oj-web-files/src/lib.rs)).

| Request | Answer |
|---|---|
| to the worker's: `wave <hash>`, with the file after the first line | `wave <hash> <rate> <channels> <frames>`: it is read from now on |
| to the worker's: `wave next` | `part`, with its samples (`f32`, one per channel for each of 65,536 frames) at `oj_bytes()`; after the last, what `oj serve` answers a [`wave`](service.md), with the frames its attacks begin on (`u32`) at `oj_bytes()` |
| to the one that sounds: `wave <hash> <rate> <channels> <frames>`, then `wave <hash> part` with the samples of each part, then `wave <hash> end <bpm> <first>` with the attacks | the song is played from what is here; a part is copied in a fraction of a block, so give at most one a block |
| to the one that sounds: `wave <hash> unplayable`, with why after the first line | said once as `failed`, and not asked for again |

A file that something else reads too, such as an `audio.sample`, is asked for as a blob besides. Bytes that come to `song` over a wire are not played in a page: only a `blob:` constant names a file it can read.

## Sound made in a page

A node of the engine that makes a sound to be kept, such as a take of an `audio.recorder`, hands it to the page a piece at a time (`oj-web/src/pieces.rs`). The audio thread never holds a long sound, and makes no file and no hash of one.

- After each block, call `oj_made()` until `oj_message_len()` is 0. Each piece is a line, `<node> <number> <channels> <rate> more|end|gone`, and then at most 8,192 frames of samples as 32-bit floats, low byte first, as a WAV file holds them.
- The pieces of one number are one sound, in order. `more` follows while it is being made, `end` is its last piece, and `gone` says that its node was taken away: let go of what came. A piece may hold no samples.
- A piece that is not taken before the next ones need its room is let go, as in a render, where nobody takes them.
- A stretch a speaker played (`past <node> keep`) has behind the line what its file is called, the frame it ended at, as `time` counts them, and the bars, when it was a press on the speaker's `keep`. When the file lies there, `ended=<seconds>` in the `recorded` line is counted from that frame to the engine's frame then.
- A layer of a looper lies in the kind's memory, not in the engine's. `holds <node>` answers `holds <module> <state> <rate>`, and that module's `oj_sound(state, number)` says where the sound lies ([code-node-abi.md](../../docs/code-node-abi.md)). The app hands it over the same way, a piece after each block (`WebEngine.takeSound`), with the number of the sound and its beats (`oj_beats`, 0 when they are not known) behind the line; every client hears `taken`, as from `oj serve`.
- Join them off the audio thread behind a WAV head, hash the file, keep it, and say `made <node> <hash>`.

In the app the worklet posts each piece as `{ type: 'made', piece }`. `src/core/web/webMade.ts` joins them, `BlobDesk.make` keeps the file, and the worklet is told `{ type: 'kept', node, hash, seconds }`: the engine hears `made`, and every client `recorded <node> blob:<hash>:<name>.wav <seconds>`, as from `oj serve`.

## Machines played from a page

The page opens the MIDI outputs and says their names (`machines`, a name on each line of the body). After each block `oj_sent()` holds what the `midi.out` nodes said in it, `oj_message_len()` bytes: a line `<frame> <bytes in hex> <port>` for each message, in order. In the app the worklet posts it with the time its block began, and `src/core/web/webMachines.ts` gives each message to the browser with the time its frame is heard. A render says nothing.

## Pictures beside the sound

A picture takes longer to make than a block of sound lasts, so neither `oj serve` nor a page makes one where the sound is made.

`oj serve` runs the nodes of the main clock, and of clocks of their own, whose kinds make or read a picture on a thread of their own (`oj/src/beside.rs`). The thread is asked at each tick for what is due, with the numbers, colours, texts and pictures those nodes read, and the engine takes what they gave between two blocks, so a picture is seen a tick later. A node that hangs is silenced after a second, and no block waits for it. A node that leads to a job stays with the engine, since a job is asked with inputs that belong together: a slow picture before a job still holds the sound. A render waits for every picture.

A page runs two engines that hold the same patch and take the same edits. One is started with `run <sample rate> sound` and runs every clock whose nodes carry no picture; the other, in a worker, with `run <sample rate> pictures`, and runs the rest (`oj-web/src/split.rs`; the page's side is `src/core/web/pictureLink.ts`). When any clock carries a picture, the main clock goes to the worker too. A patch without pictures needs no second engine: `parts` answers `ok` once it does. `run <sample rate>` alone runs everything in one engine, as a render does.

| Export | What it does |
|---|---|
| `oj_asks()` | in the engine that sounds, after a block: the ticks due in the other one, with the numbers and colours read there. `oj_message_len()` bytes, 0 when none is due |
| `oj_tick()` | in the other one, with those bytes written at `oj_request(len)`: starts these ticks, then ask `oj_next()` as for a block. 0 when the two do not hold the same patch: say it the whole patch again |
| `oj_gives()` | what the ticks gave: numbers, colours, texts, and of a picture its size, `oj_message_len()` bytes. The picture itself goes along only when a node that sounds reads it |
| `oj_take()` | in the engine that sounds, with those bytes written at `oj_request(len)`: takes them |

Send one message at a time. While its answer is on the way the frames add up, so pictures that take long come less often, and the sound never waits. `leave <hash>` tells the engine that sounds that the bytes of a blob went to the other one: `ok` when only pictures are made of it.
