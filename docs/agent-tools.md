# OpenJammer Agent Tools — quickstart for Pi

This is the carefully-crafted, Pi-style quickstart for the tool surface the
OpenJammer Ctrl/Cmd+K AI agent exposes (the deliverable of MILESTONE M7, D5 of
the Ctrl+K / AI plan). It documents **every** verb the agent may call, the
**reuse-first** workflow that produces good graphs, and the **founder-gated**
boundary that separates what ships green today from what needs a live
provider / a real Pi / a real audio device.

> **The agent is an UNTRUSTED GENERATOR, never a trusted runner.** It only ever
> EMITS tool calls; OpenJammer turns each into the SAME reversible graph-store
> verb the user already drives by hand and applies it live, so the user watches
> the graph build. There is **no Approve/Reject gate**: every edit is recorded in
> the graph's undo history, so the player reverts anything with plain **Ctrl+Z**
> (each edit its own step). The worst an agent can do is the worst a user clicking
> around the canvas can do — and every step is undoable. Reversibility plus the
> OS/Pi sandbox (jail + env allowlist) is the boundary, not a modal.
>
> The chat is **persistent and session-aware**: it auto-reattaches to your last
> Pi session (so you can return days later and continue), `/new` starts a fresh
> session, and `/resume` moves between past sessions.

---

## The reuse-first workflow

The graph is a living document. Before adding anything, GROUND your plan in what
is already there and what the registry offers — then build whole workflows in one
reversible frame, and only fall back to authoring new DSP when nothing fits:

1. **Read before you write.** Call `get_graph` to see the whole canvas and
   `find_nodes` to locate a specific node (e.g. *the* speaker). Call
   `list_node_types` so you only ever reference real types. These are
   side-effect-free.
2. **Reuse existing nodes.** If a speaker / instrument / effect already exists,
   wire INTO it instead of adding a duplicate. `find_nodes` is how you avoid a
   second speaker.
3. **Build whole workflows atomically.** Prefer `emit_plan` (describe nodes by a
   symbolic `ref` and wires by port NAME) or `batch_apply` (an ordered list of
   raw verbs) so a connected workflow lands — and reverts — as ONE frame. Run
   `validate_plan` first to catch unknown types/ports, bad directions,
   incompatible ports, feedback cycles, and "produces no sound" BEFORE you
   commit.
4. **Author a code node only as a fallback.** When no built-in or existing node
   does the job, `author_code_node` authors a brand-new DSP node from source.
   This is the last resort, not the first move — see
   [`docs/code-node-abi.md`](./code-node-abi.md) for the `.wasm` ABI + the
   host-side validation contract.

### Why a plan?

A `WorkflowPlan` lets you describe a connected graph at a HIGHER altitude — nodes
addressed by a model-chosen `ref` ("osc1", "out"), wires by the human port NAME
("Out" → "In"), exactly as a person reads them off the canvas.
`emit_plan` LOWERS that to `add_node` / `update_node_data` / `add_connection` and
applies them through the same atomic `batch_apply` path, so it is never a new
trust path — just a friendlier way to author one reversible frame. The validator
guarantees the plan is sound (refs resolve, ports exist, no illegal cycles, the
signal reaches a speaker) before a single node is created.

---

## The full tool surface

> The list below is **generated from `TOOL_CATALOGUE`** (`src/ai/tools.ts`) via
> `catalogueToMarkdown()`. A test
> (`src/ai/__tests__/agentToolsDoc.test.ts`) asserts every catalogue entry
> appears here, so this section cannot silently drift from the code.

### v1 graph verbs (each a reversible store mutation)

- **add_node** — Add a node of the given registry `type` to the canvas (e.g. "looper", "multiplier", "sampler", "speaker"). Mirrors the UI add-node action.
- **remove_node** — Remove the node with the given `nodeId` (and its dangling connections).
- **update_node_data** — Shallow-merge `data` into an existing node's data (e.g. set a gain, duration, or effect param). Mirrors the UI parameter edits.
- **add_connection** — Connect `sourceNodeId:sourcePortId` -> `targetNodeId:targetPortId`. Ports must exist and connection rules apply (see registry.canConnect).
- **remove_connection** — Remove the connection with the given `connectionId`.

### DSP-node authoring

- **author_code_node** — author a brand-new DSP node from Faust source — PREFER reusing/stitching existing nodes first. On desktop this compiles the source to a .wasm + a validated manifest and registers a first-class node with its real params; in the browser the source is stored. Reversible by deleting the node.
- **write_node** — On the core, in the desktop app: write a brand-new node as a small kind.sig program (`name`, `ports` as its kind.oj, `source` as its kind.sig) when no kind can do the job; with `language: "rust"` the source is a kind.rs, and Rust is installed first once the person says yes. Answers with the compiler's error, or places one node of it, which plays once the person allows it on the node.

### Reads / introspection (side-effect-free)

> Every read returns each node's **ports** — `{ name, direction, type }` (audio =
> blue, control/technical = grey). Wire by the port NAME you see here, never a
> guessed one — that ends the guess→reject→retry loop. `list_node_types` returns
> each type's default ports plus a `dynamicPorts` flag: when it is true the type
> generates its ports only once added, so add the node first and re-read to see
> them. An `UNKNOWN_PORT` validation error also lists the node's real port names.

- **get_graph** — Read the WHOLE current graph (every node + connection, all levels) as a compact summary. Side-effect-free. Prefer get_graph + find_nodes to REUSE existing nodes before adding new ones.
- **list_node_types** — List the node types the user can ADD, with names + descriptions, from the registry. Side-effect-free. Call this first so you only ever reference real node types.
- **find_nodes** — Find nodes in the live graph, optionally filtered by `type` (omit for all). Side-effect-free. Use it to REUSE an existing node (e.g. the single speaker) instead of adding a duplicate.

### Whole-workflow tools (one reversible frame)

- **batch_apply** — Apply an ORDERED list of mutation sub-calls as ONE atomic frame. batch_apply builds a whole connected workflow atomically — all-or-nothing: if any sub-call fails the entire frame is reverted. Applied edits are live and undoable with Ctrl+Z. Cannot be nested.
- **validate_plan** — Pre-flight a whole WorkflowPlan (nodes by ref, wires by port NAME) WITHOUT applying it. Side-effect-free: returns the structured errors (unknown type/port, bad direction, incompatible ports, feedback cycle, no path to a speaker). Prefer get_graph + find_nodes first to REUSE existing nodes, then validate_plan to repair before emit_plan.
- **emit_plan** — Build a whole WorkflowPlan in ONE reversible frame: describe nodes by a symbolic ref and wires by port NAME, and emit_plan lowers it to add_node/update_node_data/add_connection applied atomically (each edit undoable with Ctrl+Z). PREFER this for whole workflows; reuse existing nodes via get_graph/find_nodes first, and validate_plan to repair before emitting.

### Diagnostics & settings (the "help me get it working" surface)

The agent is also a **second pair of hands on the controls**: it can read the
on-device logs and the live environment, and read/write a **safe allowlist** of
settings — so "there's no sound" becomes a question it can answer from evidence
and then *fix*. The reads are side-effect-free; `update_settings` goes through the
exact store verbs the Settings panel uses and is **reversible** (Ctrl+Z restores
the previous values). It can never reach past what a user clicking the Settings
panel can do.

- **get_logs** — Read the on-device DevLog tail (newest first), optionally filtered by `levels`, `scope`, `search`, and `limit`. Side-effect-free. This is how you SEE engine xruns, node faults, MIDI, asset/plugin events, and every console line — diagnose "no sound" from evidence, not guesses.
- **get_diagnostics** — Read the environment + live audio snapshot: app version/channel/executor, cross-origin isolation, platform, whether the AudioContext is running, the measured round-trip latency, sample rate, and the selected output device. Pass a `nodeId` to instead get a NODE-scoped debug snapshot (identity, ports, data keys, a degraded flag, and the logs that mention the node) — the "why is this node silent?" facet. Side-effect-free. Call it first when the user says something is broken.
- **get_signal** — Probe a node's LIVE output level by `nodeId`: returns an instantaneous peak (0–1) or null when nothing is metered / audio is stopped. Side-effect-free. This is the one live read that catches a node which compiles and wires correctly yet outputs pure silence — if it reads ~0, probe again (a note may be between transients).
- **get_settings** — Read the user-facing settings you may change: audio sample rate, latency hint, low-latency mode, input/output device, theme, and default velocity. Side-effect-free.
- **update_settings** — Change settings via a `patch` over the safe allowlist (sampleRate, latencyHint, lowLatencyMode, outputDeviceId, inputDeviceId, themeId, defaultVelocity). Unknown keys are ignored; the change is REVERSIBLE (Ctrl+Z restores the previous values). Use it to FIX a setup — e.g. select the USB interface or switch to the interactive latency hint.
- **describe_arrangement** — Read the current SONG TIMELINE as a readable summary — tracks (by stable id), clips, addressable note details (id/pitch/tick/duration/velocity, capped per clip), sections, tempo, and automation, selection, grid, edit mode, armed tracks, click, count-in, punch and record state, all at bar.beat. Side-effect-free. GROUND yourself with this before editing the timeline (the "read the song first" twin of get_graph for the node graph).
- **edit_timeline** — Author the SONG TIMELINE with reversible primitive `verbs` or shared high-level `ops` — the SAME operation layer a human GUI drag emits — applied live and undoable with Ctrl+Z. During a live performer gesture it returns `queued: true` and lands afterward; the next `describe_arrangement` reports the queued result. Verb kinds: setTempo; setTrackMute/setTrackSolo/setTrackName/setTrackGain/setTrackPan/setTrackColor; setTrackRef (bind a track to the graph node that voices it); addGraphNode/removeGraphNode (the SONG graph, the one conduct lowers); addTrack/removeTrack/moveTrack; addSource/removeSource; addClip/removeClip/moveClip/setClipWindow/splitClip; setClipGain/setClipFades; addNote/removeNote/editNote; addLocation/removeLocation/moveLocation/setLocationName/setLoopRange/setPunchRange; rippleTracks/insertTime/removeTime; stretchClip; compound; addAutomationLane/removeAutomationLane; setAutomationPoint/removeAutomationPoint/setAutomationRange/setAutomationLaneState/setAutomationLaneInterp. Ids for ADDED entities are minted for you (omit them). Record operations: armTrack, setClick, setCountIn, record (start/stop). Timeline operations include `createClip { trackId, startTick, lengthTick, name? }` (the same atomic empty-lane Draw gesture), `addMarker { atTick, name? }` (the same marker Ctrl+M and a ruler double-click drop), moveClips, trimClip, splitAt, duplicateClips, deleteClips, setGrid, nudge, drawNote, note edits, automation edits, and range edits. Times are PPQN ticks — read ppq + bar positions from describe_arrangement first.
- **export_song** — Export the current arrangement in the desktop app. Pass `outPath` plus the native BounceSpec fields: sampleRate (44100/48000/88200/96000), bitDepth (16/24/32f), format (wav/flac), and an auto or fixed-seconds tail. Native-only; returns path, peak/clipping stats, frames, sample rate, and channels. On the core the engine renders the song and keeps the file beside the patch: outPath is not used there, and the answer gives where the file lies.

**Authoring the timeline.** `describe_arrangement` + `edit_timeline` drive the on-canvas
DAW — the same shared `Arrangement` a human drags by hand, with one shared Ctrl+Z. Read the
song first, then author it. See **[timeline.md](timeline.md)** for the shipped DAW surfaces,
editing contracts, export paths, and explicitly named remaining gaps.

**A worked "get sound back" loop.** When a player says *"I hear nothing"*: call
`get_diagnostics` (is the AudioContext even running? is the round-trip latency
sane? is a USB interface selected?), then `get_logs` with
`{ "levels": ["Warn","Error"] }` to surface xruns / node faults, then either
`update_settings` to repair the obvious cause (e.g. select the interface,
`{ "patch": { "lowLatencyMode": true } }`) or `find_nodes` + `emit_plan` to wire
the missing path to the speaker. Every step is visible in the chat and undoable.

---

## WorkflowPlan shape (for `validate_plan` / `emit_plan`)

```jsonc
{
  "nodes": [
    { "ref": "lp",  "type": "looper" },
    { "ref": "amp", "type": "multiplier", "params": { "factor": 2 } },
    { "ref": "out", "type": "speaker" }
  ],
  "wires": [
    { "from": { "ref": "lp",  "port": "Out" }, "to": { "ref": "amp", "port": "In 1" } },
    { "from": { "ref": "amp", "port": "Out" }, "to": { "ref": "out", "port": "In" } }
  ]
}
```

- `ref` is YOUR symbolic id — wires point at refs, never at real node ids.
- `type` is a built-in `NodeType` OR a registered dynamic plugin id.
- `port` is the human NAME shown on the canvas; the lowering resolves it to the
  real port id. The generic signal ports are **`In`** and **`Out`**. Their retired
  spellings (`Audio In` / `Audio Out` / `Input` / `Output` / `Audio`) and the raw
  port id still resolve, so a plan you already learned keeps working — but write
  the new names. A port with a name of its OWN keeps it and has no alias: the
  multiplier really does have `In 1` / `In 2`, which is why the wire above says
  `In 1`. When in doubt, `get_graph` reports each node's real port names.
  (This example is pinned against the live registry by
  `src/ai/__tests__/plan.test.ts` — it used to say `Audio In` into a multiplier,
  a port that has never existed.)
- `params` become the node's initial `data` (and a follow-up `update_node_data`).

The validator (`validatePlan`) checks: every wire ref resolves; each type is
known; each port NAME resolves; `from` is an output and `to` is an input; the
connection is allowed (`registry.canConnect`); there is no feedback cycle
(**looper feedback is allowed** — a `looper` output→input edge is intentional and
not treated as a cycle); and at least one node reaches a `speaker`/output sink
("produces sound"). `emit_plan` runs the validator for diagnostics but the
RUNTIME is authoritative: if the validator passed yet a sub-call still fails, the
whole frame reverts and the divergence is reported, never swallowed.

---

## On the core (`?core=1`)

When the app runs on the engine, the same tool names reach the engine
(`src/ai/coreTools.ts`, lines built in `src/ai/coreToolLines.ts`). The streamed
call and the host bridge share one run, so an edit is applied once and both hear
the engine's answer. Pi's call id rides with both, so a bridge request is only
answered by the run of its own call. What changes shape:

- **Kinds, not old types.** `list_node_types` lists the engine's kinds with their
  inputs and outputs (flow, type, default, range, unit). `type` in `add_node` and
  in a plan is a kind id (`audio.lowpass`); an old type still works where it has a
  kind. `add_node` takes an optional `id`. `initialData` and `update_node_data`
  keys are input names; `null` unsets a value. Ports are the engine's names (a
  case-insensitive match of the canvas name also resolves). A connection's id is
  the input it leads to (`node.port`), and a wire into a taken input replaces the
  old wire and says so. `get_graph` returns `{ engine: "core", nodes, connections }`.
- **One edit, one undo step (graph edits).** Every graph write (`add_node`,
  `remove_node`, `update_node_data`, `add_connection`, `remove_connection`),
  `batch_apply` and `emit_plan` is one edit to the engine and one entry in the
  person's own history, labelled `Agent: …`. The engine takes it whole or not at
  all: a refusal returns `ok: false` with the engine's reasons and leaves nothing
  behind. Results carry the `ops` sent and their `undo` lines. The page asks for
  an edit's ops one request at a time, so when the connection goes away part way
  the answer is `ok: false` with `unknown: true`: some of it may be in the patch,
  the `undo` lines of what the engine said it took are given and kept as one
  step of history, and the agent should read `get_graph` before trying again.
- **`validate_plan` mirrors the compiler.** Codes: `UNKNOWN_TYPE`, `UNKNOWN_PORT`,
  `OUT_OF_RANGE`, `WIRE_REF`, `BAD_DIRECTION`, `CANT_CONNECT`, `INPUT_TAKEN`,
  `CYCLE` (no feedback at all) and `NO_SOUND` (nothing reaches an `audio.out`).
  The engine's refusal at `emit_plan` stays authoritative.
- **Diagnostics read the engine.** `get_diagnostics` reports the engine's audio,
  notes, plugins, the files a patch uses, missing files, unknown kinds and recent
  engine lines; with a node, what is wired in and out and whether it reaches
  sound. `get_signal` reads levels by watching (`port` names an output); `get_logs`
  holds the engine's lines under scope `core`.
- **Settings.** `get_settings` / `update_settings` read and change the engine's
  audio: `outputDevice`, `inputDevice`, `latencyMs` (old keys map onto these;
  `outputDeviceId: null` is the default device). Opening an input from the agent
  is refused; only `"off"` is accepted. A settings change is not an edit of the
  patch and is **not in the undo history**: Ctrl+Z does not take it back, and the
  answer says so (`undoable: false`); change it back with `update_settings`.
- **Timeline.** `describe_arrangement` and `edit_timeline` work on the engine's
  song file, in the shared history, but not as one engine edit with the
  engine's answer: `edit_timeline` answers once the page's song has changed, the
  song is then sent to the engine, and a refusal there shows on the timeline
  (`transportError`), not in the tool's answer. Its history entry is the
  timeline's own, not labelled `Agent: …`, except when it starts the first song
  of a patch: the new song and the edit are one step `Agent: edit timeline`, and
  the person's earlier history stays. A verb the core's song does not hold (a
  gain envelope drawn inside a clip) is refused before anything changes, also
  inside a `compound`. Automation lanes are the song's: a lane moves its track's
  gain (`<track ref>:output:gain`, dB) or pan, or an unwired number input
  (`<node>.<port>`, param 0). `describe_arrangement` lists what the core's song
  does not have yet and how a lane is named.
- **Export on the core.** `export_song` asks the engine to render the song
  (`render song ...`, the request File ▸ Export makes) and answers with its
  length, peak, clipped samples, the notes the engine sent and where the file
  lies: the engine keeps it only beside the patch, in its folder of stored
  bytes, so `outPath` is not used and nothing is written elsewhere.
- **A new node on the core is written: `write_node`.** In the desktop app only,
  `write_node { name, ports, source }` writes the kind `made.<name>` beside the
  patch: `ports` is its `kind.oj` (one port a line; the `kind` line is the
  tool's), `source` its `kind.sig`, the small signal language `oj` compiles
  itself (`core/SKILL.md`, `core/README.md`, "A kind written in kind.sig" and
  its "Loops and tables": `const`, `var`, `table(N)` with `t[i]`, loops
  `for i in 0..N { }` whose bounds are known when compiled, and `once { }`;
  the tool's description teaches it with three examples, one a loop, and a
  test compiles and plays each with the real `oj`). It writes through the app's
  `core_write_kind` only (the page names no path and starts nothing), then
  reads the engine's `kinds` until the answer is about the version it wrote
  (its `"texts"`, the SHA-256 of the two texts, matches theirs) and takes the
  verdict from it (`"problem"`). The whole call takes at most 6 s, a `kinds`
  ask that does not come back included; after that it places nothing. Two
  calls for one kind run one after the other, so only one node is placed.
  It answers:
  - the compiler's error, as the engine said it
    (`kind.sig line L, column C: why`), with `ok: false`: the agent fixes it
    and calls again, at most four times;
  - or "Written. It plays once the person allows it.", and one node of the
    kind is placed where `add_node` places one, in one step of undo
    (`Agent: add made.<name>`); none when the patch has one already.

  With `language: "rust"` the source is a `kind.rs` (one file with the
  prelude, no crates, no standard library; the description gives the ABI and
  a one-pole lowpass). First the tool makes sure the app has Rust: if not, it
  asks through the assistant's guarded install (`core_rust_install`: the
  app's own dialog; a no is remembered, and then the answer is a plain
  "Rust is not installed ... write it in kind.sig"). It waits for an install
  at most 10 minutes, while one tinted pill on the assistant's message shows
  how far it is, then writes with `language: "rust"` and waits up to 45 s for
  the build's verdict (the Pi extension waits 11.5 minutes for such a call).
  Where the compiler is not fenced in (`confined` false: macOS, Windows) the
  engine builds a written `kind.rs` only after Allow, so the answer is
  "Written. It is built once the person allows it; ...". A kind keeps its
  language: the app refuses to write a `kind.sig` kind as Rust, or the other
  way round.

  The tool never allows anything: a written kind runs only once the person
  presses Allow on its node and says yes in the system's dialog, for that
  exact version. In a browser page, off the core, and while the patch is
  linked with another person's, `write_node` refuses with one sentence.
  `author_code_node` and `author_dsp_node` answer `ok: false` with one
  sentence that points to `write_node`.

---

## Auth resolves only WHO PAYS

Before the first run, the user picks a provider in the **AuthChooser** (Ctrl+K →
"Configure AI provider", or the first Tab when nothing is configured). This sets
WHO PAYS — it grants the agent no new power. OpenJammer NEVER persists the
provider key: it lives in the OS keychain (founder-gated) and is forwarded
transiently to Pi under the provider's env var (`anthropic` → `ANTHROPIC_API_KEY`,
`openai` → `OPENAI_API_KEY`, `opencode` → `OPENCODE_API_KEY`). When Pi's own
`~/.pi/agent/auth.json` would already resolve a working key, OpenJammer detects
the **conflict by outcome** and defers to Pi rather than double-injecting.

The default provider is **opencode Zen** (a free key). A non-dismissible notice
warns that, during its free period, collected data may be used to improve the
model — do not submit personal or confidential data. Claude Pro/Max
**subscription** OAuth is intentionally NOT offered (Anthropic prohibits it in
third-party tools since 2026-01-09); the Anthropic option is an **API key —
billed per token, NOT your Pro/Max plan**.

---

## Founder-gated next steps (NOT in this build)

These each need a live provider, a real Pi, or a real device, so they cannot be
verified in CI / the dev sandbox and are deliberately out of scope. The
**signatures + pure logic ship green today**; the live bodies are the founder
build's job:

1. **OS keychain storage** of the provider key (`auth_store_key` / `auth_get_key`
   / `auth_clear` via `tauri-plugin-keyring`). Today these return a typed
   `notConfigured` result; no heavy dep is added.
2. **Live OAuth loopback (Codex)** — `auth_begin_oauth` via `tauri-plugin-oauth`.
   The pure `pkce_challenge` (SHA-256 + base64url, RFC 7636-tested) is ready for
   it; no HTTP/OAuth dep is added.
3. **HTTP key validation** — `auth_validate_key` round-trips to the provider.
   Stubbed; needs an HTTP client.
4. **Persistent Pi subprocess across Tabs + a warm model cache** — today Pi is
   spawned per run (clean teardown, no hang). Keeping it warm needs a real Pi.
5. **Workspace split** — a stable `HOME` (so `~/.pi` config persists) + a
   disposable `cwd` worktree (already isolated per run).
6. **Persistent-intelligence runtime + real Pi-memory seed** — `caps.learning ===
   'pi-memory'` may seed/boost the local frecency floor via
   `paletteLearningStore.applySeedBoosts`. The seed SOURCE is a documented
   founder-gated stub today (no real Pi-memory read); the additive merge NEVER
   lowers a live local score (the local frecency floor is unconditional).
7. **Codex system-prompt-preamble CI assert** — verifying the exact preamble Pi
   sends needs a live Pi handshake.
8. **wasm RT execution host** for `author_code_node` — see
   [`docs/code-node-abi.md`](./code-node-abi.md) § "Founder-gated next steps".

See also the **`pi-openjammer-graph/`** bundled skeleton, which registers these
graph verbs as Pi tools whose `execute` round-trips post-state (D5). Mounting it
into a real Pi worktree + the persistent-intelligence install is founder-gated;
its README says so.
