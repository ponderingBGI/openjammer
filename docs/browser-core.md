# The core in a browser page

Plan step A13: Openjammer keeps playing in a browser with no desktop app, on the new core. This note says how, what is out of reach, and the pull requests that get there. The first of them is built: `?core=web`.

## What `oj-web` can do today

`core/oj-web` is the core as one WebAssembly module with no imports: 721 KB built (`cargo build --release -p oj-web --target wasm32-unknown-unknown`), 261 KB gzipped. It holds kinds, a patch and its layout, and answers requests in the lines of `oj serve`'s door:

- ops of the patch and the layout, answered with `undo` lines (so undo works as on a served engine), `patch`, `layout`, `check`, `layout tidy`, `kinds` (added in this step: the same `kind <json>` lines as `oj serve`);
- running: `run <rate>`, then `oj_run`/`oj_next` per block of at most 128 frames, with the page calling each kind's module; `watch`, `told`, `pixels`, `blob <hash>` (checked against the hash), `missing`;
- merging: `peer`, `merge`, `log`, stamped ops.

What a served engine does and `oj-web` does not: write files (patch, layout, log, song, recorder takes, blobs), the song and the timeline, the transport's `transport` requests, sound devices and MIDI devices by name, plugins (CLAP, VST3, AU), kinds run by a worker program, renders to a file, groups made from nodes (`group`, `inside <kind> <op>`), presence (`who`, `here`), sync with another engine, and building kinds from source. A page has no `rustc`, so every kind it runs is built ahead of time.

## Design

**Transport.** `CoreSession` already takes a socket factory. In a page its sockets are `MessagePort`s (`src/core/web/portSocket.ts`), and on the other end a door (`webDoor.ts`) speaks the lines `oj serve` speaks: greeting with a word, one request a line, `ok` or `refused`, and the events a served engine tells every client (`op`, `layout`, `value`, `print`, `failed`, `problem`, `audio muted|unmuted|changed`). So one adapter, `coreGraph.ts` and everything above it, serves an engine on the computer and the engine in the page. What the door cannot do it refuses with a reason (`the engine in this page does not do 'song' yet`), as a served engine refuses what it cannot do, so each part of the interface says so where it is.

**Where the engine runs.** In the AudioWorklet (`ojWebProcessor.ts`): `oj-web`, every kind's module and the door, on the audio thread, one block per `process()`. Requests are handled between blocks, on the same thread, so the engine has one owner and no locks. The main thread fetches and checks files, starts the `AudioContext` on a touch, and hands each new client a channel. No `SharedArrayBuffer`, so cross-origin isolation is not needed for this path. Heavy work on the audio thread (a `load` of a large patch, picture jobs) would cause dropouts; when that shows, requests move to a worker that holds the patch and sends the running engine its compiled changes, which is a later step and not needed for the patches shipped today.

**Kinds.** `bun run build:core-web` (`scripts/build-core-web.ts`) stages `public/core-web/`: the engine, each shipped kind's manifest, its module (from `oj build --out`, which uses the prebuilt modules when `OJ_PREBUILT` names them), the patch of a kind made of a patch, the example patches, and `index.json` with the SHA-256 of each file. Today: 54 kinds, 43 modules (241 KB), 976 KB in all. Plugins and kinds run by a worker are left out, and `oj` runs with an empty home so no kind of the building computer stands in for a shipped one. The page (`webAssets.ts`) fetches only what the index lists, only in the shapes `oj_web.wasm`, `kinds/<id>.oj|.wasm|.patch.oj`, `examples/<name>.oj`, from its own origin with redirects refused, and refuses a file whose hash differs. Every module is instantiated with no imports; one that imports anything is refused.

**Where things live.** Today the example lives in the engine's memory only: a reload starts it again. Next, the page keeps its patch, layout, merge log and blobs in OPFS (`navigator.storage.getDirectory()`), one folder per project, written op by op from the stamped lines `oj-web` already produces (`peer`, `log`), and read back with `merge` on load. The song follows once `oj-web` holds a song.

**Out of reach in a page, and how the interface says so.** Native plugins; sound and MIDI devices by name (the page plays on the browser's output, and the audio chip says `This browser`; Web MIDI can feed `note` later); `oj render` to a file path (a render can come back as bytes for a download instead); kinds run by a worker program; building or editing a kind's source; linking with an engine on another computer. Each is a request the door refuses with a reason, which the existing toasts and panels show. The device picker on the Speaker card is not hidden yet (see the steps).

**Offline.** The service worker already precaches `*.wasm`. The next step adds `core-web/**/*.{json,oj}` to its precache, so an installed page plays with no network.

**Security.** The engine on the audio thread has no `fetch`, no sockets and no `importScripts`; it runs only bytes the main thread checked against the index. A patch never names a URL or a file: kinds are looked up by id in the index, and blobs come only as bytes the page was given, checked against their hash. No node authoring in a page: there is no compiler, and none is added.

## The first step (this pull request)

`?core=web` starts the engine in the page, loads the shipped example `wobble`, and the canvas shows it through the existing adapter. Knobs, wires and Ctrl+Z work as on a served engine, the sound follows, and the pill's play button holds and gives back the sound. Nothing of the old engine runs on this path (no old worklet, no old `AudioContext`); the default page is unchanged. Not yet: keeping the patch, other examples, blobs, offline, hiding the device picker.

## Steps, each a pull request that leaves `canari` working

1. **The engine in the page** (this one, about 1,500 lines with tests): `?core=web`, the door, the staging script, `kinds` in `oj-web`.
2. **Projects in OPFS** (about 1,200): a project folder per patch, op by op with the merge log, open, new and recent in the File menu, the example as the first project; import of the old browser autosave if the owner wants it (plan question 5).
3. **Blobs and samples** (about 800): the library's stored bytes in OPFS, `blob` and `missing` through the door, dropping a sound file; the `sampler` and `soundfont` examples.
4. **Offline and deploy** (about 400): precache `core-web/`, stage it in the web build (Vercel needs Rust with the wasm target, or the staged folder is built in CI and published as an artifact), the J5 offline journey on the core.
5. **Faces that ask the computer** (about 600): hide the device picker and other device controls on the page engine, Web MIDI into `midi.in` with `note`, an explicit list of what the page cannot do in the help.
6. **The song in the page** (about 2,000, may split): the timeline and transport requests in `oj-web` or the door, arrangement and piano roll on the page engine.
7. **Render to a download** (about 600): `render` answered with bytes the page saves, so export works in the browser on the core (plan L17).
8. **Default** (plan B3, about 300): `?core=web` becomes what the browser opens without `?core=1`; the old engine's browser path can then go (plan C2, C3).

## Questions for the owner

1. Is `?core=web` the right switch name, and should the browser default to it once steps 2 and 4 land?
2. Deploy: install Rust and the wasm target in the Vercel build, or build `public/core-web/` in CI and publish it with the site? Committing the built files (about 1 MB, rebuilt on every kind change) is the third way; it is how the old engine's wasm is shipped.
3. Kinds run by a worker (`picture.openai`, `picture.comfyui`) reach the network. Leave them out of the page for good, or run them through a page-side proxy with the same `needs` check?
