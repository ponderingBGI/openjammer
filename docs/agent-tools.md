# The tools of the Ctrl+K agent

The agent (Pi) runs in the desktop app. It may only call the tools below. Each edit is made the way a person makes it, shows on the canvas at once, and is taken back with Ctrl+Z. There is no approve step: undo, the file jail and the short list of tools are what holds it.

The lists are the text of `TOOL_CATALOGUE` in `src/ai/tools.ts`, word for word; `src/ai/__tests__/agentToolsDoc.test.ts` checks that. The tools reach the engine through `src/ai/coreTools.ts`.

## How to work

1. Read first: `get_graph`, `find_nodes`, `list_node_types`.
2. Use what is there. Wire into the output that exists; do not add a second one.
3. Build a whole patch in one step with `emit_plan` or `batch_apply`, checked first with `validate_plan`.
4. Write a new node only when no kind does the job.

## Edit the patch

- **add_node** — Add a node of the given registry `type` to the canvas (e.g. "looper", "multiplier", "sampler", "speaker"). Mirrors the UI add-node action.
- **remove_node** — Remove the node with the given `nodeId` (and its dangling connections).
- **update_node_data** — Shallow-merge `data` into an existing node's data (e.g. set a gain, duration, or effect param). Mirrors the UI parameter edits.
- **add_connection** — Connect `sourceNodeId:sourcePortId` -> `targetNodeId:targetPortId`. Ports must exist and connection rules apply (see registry.canConnect).
- **remove_connection** — Remove the connection with the given `connectionId`.

## Write a node

- **write_node** — On the core, in the desktop app: write a brand-new node as a small kind.sig program (`name`, `ports` as its kind.oj, `source` as its kind.sig) when no kind can do the job; with `language: "rust"` the source is a kind.rs, and Rust is installed first once the person says yes. Answers with the compiler's error, or places one node of it, which plays once the person allows it on the node.

## Read the patch

- **get_graph** — Read the WHOLE current graph (every node + connection, all levels) as a compact summary. Side-effect-free. Prefer get_graph + find_nodes to REUSE existing nodes before adding new ones.
- **list_node_types** — List the node types the user can ADD, with names + descriptions, from the registry. Side-effect-free. Call this first so you only ever reference real node types.
- **find_nodes** — Find nodes in the live graph, optionally filtered by `type` (omit for all). Side-effect-free. Use it to REUSE an existing node (e.g. the single speaker) instead of adding a duplicate.

## Whole patches

- **batch_apply** — Apply an ORDERED list of mutation sub-calls as ONE atomic frame. batch_apply builds a whole connected workflow atomically — all-or-nothing: if any sub-call fails the entire frame is reverted. Applied edits are live and undoable with Ctrl+Z. Cannot be nested.
- **validate_plan** — Pre-flight a whole WorkflowPlan (nodes by ref, wires by port NAME) WITHOUT applying it. Side-effect-free: returns the structured errors (unknown type/port, bad direction, incompatible ports, feedback cycle, no path to a speaker). Prefer get_graph + find_nodes first to REUSE existing nodes, then validate_plan to repair before emit_plan.
- **emit_plan** — Build a whole WorkflowPlan in ONE reversible frame: describe nodes by a symbolic ref and wires by port NAME, and emit_plan lowers it to add_node/update_node_data/add_connection applied atomically (each edit undoable with Ctrl+Z). PREFER this for whole workflows; reuse existing nodes via get_graph/find_nodes first, and validate_plan to repair before emitting.

## Logs, sound and settings

- **get_logs** — Read the on-device DevLog tail (newest first), optionally filtered by `levels`, `scope`, `search`, and `limit`. Side-effect-free. This is how you SEE engine xruns, node faults, MIDI, asset/plugin events, and every console line — diagnose "no sound" from evidence, not guesses.
- **get_diagnostics** — Read the environment + live audio snapshot: app version/channel/executor, cross-origin isolation, platform, whether the AudioContext is running, the measured round-trip latency, sample rate, and the selected output device. Pass a `nodeId` to instead get a NODE-scoped debug snapshot (identity, ports, data keys, a degraded flag, and the logs that mention the node) — the "why is this node silent?" facet. Side-effect-free. Call it first when the user says something is broken.
- **get_signal** — Probe a node's LIVE output level by `nodeId`: returns an instantaneous peak (0–1) or null when nothing is metered / audio is stopped. Side-effect-free. This is the one live read that catches a node which compiles and wires correctly yet outputs pure silence — if it reads ~0, probe again (a note may be between transients).
- **get_settings** — Read the user-facing settings you may change: audio sample rate, latency hint, low-latency mode, input/output device, theme, and default velocity. Side-effect-free.
- **update_settings** — Change settings via a `patch` over the safe allowlist (sampleRate, latencyHint, lowLatencyMode, outputDeviceId, inputDeviceId, themeId, defaultVelocity). Unknown keys are ignored; the change is REVERSIBLE (Ctrl+Z restores the previous values). Use it to FIX a setup — e.g. select the USB interface or switch to the interactive latency hint.

## The song

- **describe_arrangement** — Read the current SONG TIMELINE as a readable summary — tracks (by stable id), clips, addressable note details (id/pitch/tick/duration/velocity, capped per clip), sections, tempo, and automation, selection, grid, edit mode, armed tracks, click, count-in, punch and record state, all at bar.beat. Side-effect-free. GROUND yourself with this before editing the timeline (the "read the song first" twin of get_graph for the node graph).
- **edit_timeline** — Author the SONG TIMELINE with reversible primitive `verbs` or shared high-level `ops` — the SAME operation layer a human GUI drag emits — applied live and undoable with Ctrl+Z. During a live performer gesture it returns `queued: true` and lands afterward; the next `describe_arrangement` reports the queued result. Verb kinds: setTempo; setTrackMute/setTrackSolo/setTrackName/setTrackGain/setTrackPan/setTrackColor; setTrackRef (bind a track to the graph node that voices it); addGraphNode/removeGraphNode (the SONG graph, the one conduct lowers); addTrack/removeTrack/moveTrack; addSource/removeSource; addClip/removeClip/moveClip/setClipWindow/splitClip; setClipGain/setClipFades; addNote/removeNote/editNote; addLocation/removeLocation/moveLocation/setLocationName/setLoopRange/setPunchRange; rippleTracks/insertTime/removeTime; stretchClip; compound; addAutomationLane/removeAutomationLane; setAutomationPoint/removeAutomationPoint/setAutomationRange/setAutomationLaneState/setAutomationLaneInterp. Ids for ADDED entities are minted for you (omit them). Record operations: armTrack, setClick, setCountIn, record (start/stop). Timeline operations include `createClip { trackId, startTick, lengthTick, name? }` (the same atomic empty-lane Draw gesture), `addMarker { atTick, name? }` (the same marker Ctrl+M and a ruler double-click drop), moveClips, trimClip, splitAt, duplicateClips, deleteClips, setGrid, nudge, drawNote, note edits, automation edits, and range edits. Times are PPQN ticks — read ppq + bar positions from describe_arrangement first.
- **export_song** — Export the current arrangement in the desktop app. Pass `outPath` plus the native BounceSpec fields: sampleRate (44100/48000/88200/96000), bitDepth (16/24/32f), format (wav/flac), and an auto or fixed-seconds tail. Native-only; returns path, peak/clipping stats, frames, sample rate, and channels. On the core the engine renders the song and keeps the file beside the patch: outPath is not used there, and the answer gives where the file lies.

More about the song: [timeline.md](timeline.md).

## A plan

```jsonc
{
  "nodes": [
    { "ref": "osc", "type": "audio.saw", "params": { "freq": 110 } },
    { "ref": "lp",  "type": "audio.lowpass", "params": { "cutoff": 800 } },
    { "ref": "out", "type": "audio.out" }
  ],
  "wires": [
    { "from": { "ref": "osc", "port": "audio" }, "to": { "ref": "lp",  "port": "audio" } },
    { "from": { "ref": "lp",  "port": "audio" }, "to": { "ref": "out", "port": "audio" } }
  ]
}
```

- `ref` is a name of your own, used only in the plan.
- `type` is a kind's id. The old app's node types (`looper`, `speaker`) still work where a kind stands for them.
- `port` is the engine's name for the port, in any case.
- `params` are constants for value inputs.

`validate_plan` answers with codes: `UNKNOWN_TYPE`, `UNKNOWN_PORT`, `OUT_OF_RANGE`, `WIRE_REF`, `BAD_DIRECTION`, `CANT_CONNECT`, `INPUT_TAKEN`, `CYCLE`, `NO_SOUND`. The engine has the last word when the plan is applied.

## What the engine does with a call

- **One edit, one step of undo**, named `Agent: ...`. The engine takes the whole edit or none of it. A refusal gives `ok: false` with its reasons. If the connection goes away part way, the answer has `unknown: true`: read the graph again.
- **One wire per input.** A wire into a taken input replaces the old one and says so. A connection's id is the input it leads to (`node.port`).
- **`null` in `update_node_data`** puts an input back to its default.
- **Settings are not in the undo history.** The answer says `undoable: false`; change them back with `update_settings`. The agent cannot open a sound input, only close it.
- **`edit_timeline` answers before the engine has checked the song.** A later refusal shows on the timeline.
- **`export_song` keeps the file beside the patch** and says where. `outPath` is not used.

## Writing a node

`write_node` writes the kind `made.<name>` beside the patch: `ports` becomes its `kind.oj`, `source` its `kind.sig` ([the language](../core/README.md#a-kind-written-in-kindsig)). It answers with the compiler's error, or places one node.

- With `language: "rust"` the source is a `kind.rs`. If the app has no Rust, it asks the person before it installs it.
- **It never runs on its own.** The person allows this exact version on the node, in a window of the system.
- It is refused in a browser page, and while the patch is linked with another computer.

What a built kind exports: [code-node-abi.md](code-node-abi.md).

## Who pays

The person picks a provider in Ctrl+K and uses a key of their own. OpenJammer does not write the key to disk. It gives it to Pi in that provider's environment variable. When Pi has a working key of its own too, the app says so.

Not built: keeping the key in the system's keychain, signing in with an account, and checking a key before use (`src-tauri/src/auth.rs` answers `notConfigured`).
