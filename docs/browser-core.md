# The core in a browser page

Plan step A13: Openjammer keeps playing in a browser with no desktop app, on the new core. This note says how, what is out of reach, and the pull requests that get there. The first of them is built: `?core=web`.

## What `oj-web` can do today

`core/oj-web` is the core as one WebAssembly module with no imports: 721 KB built at step 1 (`cargo build --release -p oj-web --target wasm32-unknown-unknown`), 261 KB gzipped; with the song (step 6) 999,942 bytes, 365 KB gzipped, just under the 1 MB that `oj/tests/web.rs` allows. It holds kinds, a patch and its layout, and answers requests in the lines of `oj serve`'s door:

- ops of the patch and the layout, answered with `undo` lines (so undo works as on a served engine), `patch`, `layout`, `check`, `layout tidy`, `kinds` (added in this step: the same `kind <json>` lines as `oj serve`);
- running: `run <rate>`, then `oj_run`/`oj_next` per block of at most 128 frames, with the page calling each kind's module; `watch`, `told`, `pixels`, `blob <hash>` (checked against the hash), `missing`;
- merging: `peer`, `merge`, `log`, stamped ops.

What a served engine does and `oj-web` does not: write files (patch, layout, log, song, recorder takes, blobs), sound takes, sound devices and MIDI devices by name, plugins (CLAP, VST3, AU), kinds run by a worker program, renders to a file, groups made from nodes (`group`, `inside <kind> <op>`), presence (`who`, `here`), sync with another engine, and building kinds from source. A page has no `rustc`, so every kind it runs is built ahead of time.

## Design

**Transport.** `CoreSession` already takes a socket factory. In a page its sockets are `MessagePort`s (`src/core/web/portSocket.ts`), and on the other end a door (`webDoor.ts`) speaks the lines `oj serve` speaks: greeting with a word, one request a line, `ok` or `refused`, and the events a served engine tells every client (`op`, `layout`, `value`, `print`, `failed`, `problem`, `audio muted|unmuted|changed`). So one adapter, `coreGraph.ts` and everything above it, serves an engine on the computer and the engine in the page. What the door cannot do it refuses with a reason (`the engine in this page does not do 'song' yet`), as a served engine refuses what it cannot do, so each part of the interface says so where it is.

**Where the engine runs.** In the AudioWorklet (`ojWebProcessor.ts`): `oj-web`, every kind's module and the door, on the audio thread, one block per `process()`. Requests are handled between blocks, on the same thread, so the engine has one owner and no locks. The main thread fetches and checks files, starts the `AudioContext` on a touch, and hands each new client a channel. No `SharedArrayBuffer`, so cross-origin isolation is not needed for this path. Heavy work on the audio thread (a `load` of a large patch, picture jobs) would cause dropouts; when that shows, requests move to a worker that holds the patch and sends the running engine its compiled changes, which is a later step and not needed for the patches shipped today.

**Kinds.** `bun run build:core-web` (`scripts/build-core-web.ts`) stages `public/core-web/`: the engine, each shipped kind's manifest, its module (from `oj build --out`, which uses the prebuilt modules when `OJ_PREBUILT` names them), the patch of a kind made of a patch, the example patches, and `index.json` with the SHA-256 of each file. Today: 54 kinds, 43 modules (241 KB), 976 KB in all. Plugins and kinds run by a worker are left out, and `oj` runs with an empty home so no kind of the building computer stands in for a shipped one. The page (`webAssets.ts`) fetches only what the index lists, only in the shapes `oj_web.wasm`, `kinds/<id>.oj|.wasm|.patch.oj`, `examples/<name>.oj`, from its own origin with redirects refused, and refuses a file whose hash differs. Every module is instantiated with no imports; one that imports anything is refused.

**Where things live.** The page keeps its projects in OPFS (`navigator.storage.getDirectory()`), in `openjammer-core/projects/<id>/`, one folder per project, named by an id the page makes (`p` and 16 hex digits), never by its name or anything a patch says (`webStorage.ts`). A folder holds `meta.json` (name, made, last opened), `log`, `versions.json` and, from step 3, `blobs/`. The song is kept in `log` beside the patch (step 6).

**Saving is never asked for.** The engine in the page has a peer name, so every edit it takes is stamped; the door hands those lines to the main thread, which appends them to `log`, one line each (`p ` for the patch, `l ` for the layout, `webLog.ts`). A new project is a folder at once, under a made-up name (`Song 2`), renamed in place by clicking its name. Opening a project merges its log into a fresh engine (`merge`, never `load`, so the stamps stay the project's; `webBoot.ts`). There is no Save, no unsaved state and no prompt: the top bar shows nothing while all is well, and a pill only when something is wrong (`Not saved`, `Read only`, `No engine`), the reason on hover.

**Durability.** Every write goes through `createWritable`, which writes beside the file and puts it in place on `close`: a write cut short leaves the file as it was. A last line with no end (a log written by anything else, or by a browser that does not keep that promise) is not read, and the tab that holds the project drops it before writing on. A write that fails keeps its lines and goes with the next edit, in order, so the log has no gap. A tab closed or reloaded while a write is under way cannot wait for it: what is not on disk yet goes to `localStorage` on `pagehide` and the next tab appends it (a line written twice merges as once). An edit is on disk once its write resolves; nothing in the page claims more.

**Two tabs.** A tab holds a Web Lock named after its project for as long as it lives. A second tab on the same project opens it **read only**: it plays it, shows `Read only` (hover: "Open in another tab"), and its engine refuses every edit, so it writes nothing. Without Web Locks every tab may write; the merge log keeps both tabs' edits, but each tab shows only its own until reloaded.

**Storage refused or full.** Private windows, storage turned off, a full disk: the page plays the example (or keeps playing what it has), shows `Not saved` with the reason on hover, and says it once in the console. Edits that could not be written are tried again with the next edit.

**Versions.** On top of the log, `src/core/versions.ts` keeps a version history that both the page and (later) the desktop app can use: it knows nothing of OPFS or of which engine it talks to. A version is a place in the log (its length in bytes) and a snapshot of the patch and layout there, as the engine says them (`patch`, `layout`), with the time, a summary in the words the Undo button already uses (`Set value`, `Deleted`, `Moved`, from `describeHistoryEntry`), and a name if one was given. Versions are taken on open (when the project differs from its newest version), after 20 s without an edit, at least every 3 minutes while editing goes on, and just before a destructive edit (a node deleted, a kind changed: the engine posts the snapshot before it applies the edit, at most once in 5 s). Going back to a version `load`s its snapshot into the running engine as one edit: the engine stamps what changed, the log keeps it, every client is told `reloaded`, and the step back is itself a version, so going back is undone by going back again. Kept: every version of the last hour, the newest of each hour for a day, the newest of each day before that, every named version, the newest; at most 300 unnamed. Measured on the shipped example: the log is 854 bytes after the first open and about 90 bytes an edit (10,000 edits, about 0.9 MB); a snapshot is 281 bytes; a month of 8-hour days with a version every 3 minutes compacts to 57 versions, 24 KB. A patch of 10 KB would make that about 0.6 MB. The log is never shortened yet; the snapshots are what would let it start at the oldest kept version.

**The version list.** One button in the top bar (a clock arrow, "Versions") opens the list, newest first: time, the summary or the name. Selecting a row gives `Go back` and `Name`. A preview on the canvas when hovering a row is not built: the canvas draws the live engine's patch, and showing another one needs a second, read-only projection. It is listed as a follow-up.

**Out of reach in a page, and how the interface says so.** Native plugins; sound and MIDI devices by name (the page plays on the browser's output, and the audio chip says `This browser`; Web MIDI can feed `note` later); `oj render` to a file path (a render can come back as bytes for a download instead); kinds run by a worker program; building or editing a kind's source; linking with an engine on another computer. Each is a request the door refuses with a reason, which the existing toasts and panels show. The device picker on the Speaker card is not hidden yet (see the steps).

**Offline.** The service worker already precaches `*.wasm`. The next step adds `core-web/**/*.{json,oj}` to its precache, so an installed page plays with no network.

**Security.** The engine on the audio thread has no `fetch`, no sockets and no `importScripts`; it runs only bytes the main thread checked against the index. A patch never names a URL or a file: kinds are looked up by id in the index, and blobs come only as bytes the page was given, checked against their hash. No node authoring in a page: there is no compiler, and none is added.

## The first step

`?core=web` starts the engine in the page, loads the shipped example `wobble`, and the canvas shows it through the existing adapter. Knobs, wires and Ctrl+Z work as on a served engine, the sound follows, and the pill's play button holds and gives back the sound. Nothing of the old engine runs on this path (no old worklet, no old `AudioContext`); the default page is unchanged. Not yet: keeping the patch, other examples, blobs, offline, hiding the device picker.

## The second step

Projects kept in the page, as above: one folder per project, written edit by edit from the stamped log and merged back on open; a reload comes back to the same project with its layout; New Project and Recent Projects in the existing File menu (no folders, no Save on this path; Export Patch Folder stays); rename in place; versions with go back and names; a second tab read only; storage refused or full shown as one pill. The missing-engine message of step 1 is now a console message and a `No engine` pill. `oj-web` says a layout stamp as `layout stamped <line>` and takes either form in `merge`. Not in this step: the old browser autosave (an old project is made of the old engine's graph, and importing it needs `group`, blobs and samples through the door, which the page does not do yet: it follows step 3), blobs, a canvas preview of a version, shortening the log.

**The desktop app and the same history.** Today `oj serve` writes the patch file on every op (beside it, then renamed into place) and, once a client says `sync`, keeps `<patch>.log`; there is no version history and no autosave beyond that. To give it the same history from the same code: the app's page makes a `VersionKeeper` whose `snapshot` asks the served engine `patch` and `layout` (and the log's length, a new `log size` request or the file's size), whose `restore` sends `load` and `layout load` (a request `oj serve` would need to accept, with `reloaded` told to everyone as it already is for a file changed on disk), whose `persist` writes `<patch>.versions.json` beside the patch through the desktop bridge, and whose `before` comes from the engine telling `before <snapshot>` ahead of a `del` or `kind`. About 400 lines: two requests in `oj serve`, the bridge call, and the keeper wired where `webCore.ts` wires it.

## The third step

**Sounds.** A project's stored bytes are files in its folder, `blobs/<hash>`, named by the SHA-256 of their bytes and nothing else: the page picks every path, and a name a patch gives a sample is only shown. The door answers `blobs`, `keep`, `blob` pieces and `fetch` on the main thread (`webBlobs.ts`), with `oj serve`'s rules: it takes only bytes the patch names and lacks, or bytes a client said it will `keep` (the library, kept in `library.json`); pieces must follow each other; the whole must hash to its name; `fetch` gives only blobs the patch names. Bytes taken are written, then given to the engine (`give`, which checks the hash again). On open, and before a step back to a version, every blob the engine lacks is given from the folder before anyone connects, so a reload shows no sample missing. A blob is deleted only when no kept version's patch, the current patch or the library names it, and only one that was there when the tab opened. `song sound` is answered from the same folder once the page has a song (step 6).

**The old browser song.** When this browser kept an autosave of the old app (`openjammer-graph-v2`, else `openjammer-emergency-backup`) and it was not brought in yet, the bar shows `Old song` (the File menu has Import Old Song). It makes a new project with the importer the File menu uses for old projects (`src/core/importOld.ts`), with the library's samples where this browser still has them, whose first version is `Imported`; the old data is only read. What it does not bring: old containers come in as plain nodes (the page makes no groups). From step 6 the old arrangement comes in too, as the new project's song.

**Delivery.** `.github/workflows/deploy-web.yml` builds `public/core-web` and the site from one commit after CI passed on `main` (production) or `canari` (preview), checks the staged files against `index.json` (`bun run check:core-web`, also in the CI job App on the core, which stages it for the page's integration tests and `e2e/core-web.spec.ts`), and deploys with `vercel deploy --prebuilt`. It does nothing until the secret `VERCEL_TOKEN` and the ids `VERCEL_ORG_ID` and `VERCEL_PROJECT_ID` (variables or secrets) are set; until then Vercel's own Git deploys go on, without the engine, and the page shows `No engine`. Once it deploys, Vercel's own deploys of these branches are turned off so that nothing deploys twice.

Not in this step: a sound file dropped on a track (no song until step 6).

## The fourth step

**Offline, one build.** The service worker precaches `core-web/` (the engine, every kind, the examples and their bytes) with the page, when it is staged. A production build also inlines the SHA-256 of the `index.json` it was built with, and the page refuses an index of any other build: the pill then says `Reload` (hover: the page and its engine are of different builds). So a page never runs an engine of another deploy, whatever a cache or a worker holds. A waiting worker serves its own build's page and engine until it is activated, and the activated one serves the new build's. The dev server pins nothing.

**Examples.** `wobble`, `sampler` and `soundfont` are staged with the bytes they name (`examples/<name>.blobs/<hash>`, listed and checked like every file). File ▸ New from Example makes a project of one, its bytes in the project's folder; it plays with no network.

**Browsers.** Only Chromium is installed here, so the spec has not run in Firefox or WebKit. Writes fall back to writing in place where `FileSystemHandle.move` is missing (tested in Chromium with it removed). A browser without `createWritable` on the page's files plays the example unsaved, with the `Not saved` pill.

## The fifth step

**Notes in the page.** `oj-web` takes `note` as `oj serve` does (`on`, `off`, `bend`, `cc`, `midi <hex>`, with `channel=` and `at=`), only for a `keys.in` or `midi.in` of the patch, and gives each note in the block of sound that holds its frame. The notes code is the `oj-notes` crate, shared with `oj`. Playing is not editing: nothing is stamped, kept or in undo. A read-only tab can play too.

**Web MIDI.** The browser is asked for MIDI only when `MIDI` is pressed on a `keys.in` or `midi.in`, never on load. What its devices play goes to that node as `note <node> midi ...`. The state is a pill on the node (`MIDI 2`, with the devices in its hover hint, or `No MIDI` with the reason).

**No devices of its own.** On the page engine the device row and Choose… of a `midi.in` are hidden, and so is the engine's MIDI device browser. A control is not learned, since the engine does not learn one in a page; Alt-click still takes one out of the map. The speaker's output select is hidden. An `audio.in` shows `No input`. Settings ▸ Audio shows the browser's sound (latency, rate) and Key velocity, with no device, buffer or rate to choose.

**What a page cannot do** is one hover hint, on the `In a browser` chip in the keys help: choosing a sound card, hearing an input or recording, opening MIDI devices itself, learning a control, plugins and kinds that reach the network, and making new kinds. Since step 6 the song plays in the page, and the hint no longer names it.

## The sixth step (this pull request)

**The song in the page.** `oj-web` plays `timeline.track` with the same code as the desktop core: the conductor, the song checks and the track host (`oj_timeline::host`: which inputs a lane may move, the mix a track gives, decoding a sound, applying song ops all or none) now live in `core/oj-timeline` and both `oj`'s sandbox and `oj-web` call them. The wasm still has no imports. `oj-web` answers `song`, `song load`, `song <op>`, `song sound <hash>` (from bytes the page gave it), `transport`, `news`, `time`, `record` and `takes`, as `oj serve` does. The Canvas / Arrangement switch and `timeline.track` are back in the page.

**Kept beside the patch.** Every song op the engine takes is an `s <op>` line in the project's `log`, next to `p ` and `l `. Song ops are not stamped (the engine stamps patch ops only), so on open the page says `song load` with the song the log builds, and op by op if that is refused. A version's snapshot holds the song too: going back to a version brings its song back (a version with no song gives an empty one), and the song is part of what makes two versions differ. No Save, no prompt.

**Recording.** Notes played into an armed track (keys, Web MIDI) are taken as `oj serve` takes them and written into the song as takes when recording stops. Sound takes are left out: a page hears no input, so `audio.recorder` and `audio.in` stay silent, Record audio is not offered, and a recorder says so. There is no take journal (there are no files); a take is in the song, and the song is in the log, once recording stops.

**The old arrangement.** Import Old Song brings the old arrangement as the new project's song, with the same rules as the desktop importer: it opens no file path an imported file names and opens or watches no input; takes come from the old library's bytes where this browser still has them, else the track is left empty.

**Left out.** Sound takes (above). Notes held by a track whose wire is removed while playing are not let go as the sandbox does (a stuck note until stop). A sound is decoded on the audio thread when it is given, so a long sound can cause one dropout. An imported take has no waveform picture until it is brought in again. A transport is known to the door one block after the edit that made it.

**For step 7 (render).** The Export button already shows on the arrangement; the door refuses `render`. `oj serve` renders off the engine, on a copy (`render_off_the_engine`); the page can do the same with a second `oj-web` in a worker, given the patch, the song and their bytes, running blocks as fast as it can and giving WAV bytes for a download. The sounds a song names are in the project's `blobs/`, so the worker needs no network.

**For step 8 (default).** Opening a project merges its log; with a long song log the `s ` lines are replayed each open, so shortening the log (start at the oldest kept version) matters more once the page is the default.

## Steps, each a pull request that leaves `canari` working

1. **The engine in the page** (done): `?core=web`, the door, the staging script, `kinds` in `oj-web`.
2. **Projects in OPFS** (done): projects, autosave and versions, as above.
3. **Blobs and samples** (done): the project's stored bytes in OPFS through the door, the old browser autosave imported once, the prebuilt deploy (inert until its token is set).
4. **Offline** (done): precache `core-web/` pinned to the build, the `sampler` and `soundfont` examples, the J5 offline journey on the core.
5. **Faces that ask the computer** (done): hide the device picker and other device controls on the page engine, Web MIDI into `midi.in` with `note`, an explicit list of what the page cannot do in the help.
6. **The song in the page** (this one): the timeline and transport requests in `oj-web` or the door, arrangement and piano roll on the page engine.
7. **Render to a download** (about 600): `render` answered with bytes the page saves, so export works in the browser on the core (plan L17).
8. **Default** (plan B3, about 300): `?core=web` becomes what the browser opens without `?core=1`; the old engine's browser path can then go (plan C2, C3).

## What the owner decided

1. `?core=web` stays, and becomes the browser default after saving (this step) and offline work (step 4).
2. Delivery: CI builds `public/core-web` and the site from one commit and deploys them with `vercel deploy --prebuilt` (this step).
3. Kinds that reach the network stay out of the page for now.
4. Everything autosaves, with a version history (this step).
5. No node authoring in a page.
