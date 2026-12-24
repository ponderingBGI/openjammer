# The stability contract

What OpenJammer promises will not break, and what may change at any time.

What a plugin may be licensed as is a separate matter, and [LICENSE-EXCEPTION.md](../LICENSE-EXCEPTION.md) settles it without this page.

## 1. Two promises

| Surface | Promise |
|---|---|
| **What is saved**: a project, and the id of each node's kind | It keeps opening. |
| **What code inside the engine is written against** | It holds within one build only. |

## 2. The saved project

A saved project opens in later versions, and nothing in it is dropped without a word.

- **Today** a project is a patch: a text file of ops ([core/docs/patch.md, "A patch"](../core/docs/patch.md)) and the files beside it that start with its name. A node names its kind by id, such as `audio.gain`.
- A patch that names a kind this computer does not have is refused with the kind's name (`unknown kind 'my.gone'`). Its file stays as it is. Only a plugin that is missing has a stand-in: its node keeps its wires, values and state, and plays again once the plugin is installed.
- The patch file carries no version number.
- **Projects of the old app** are imported: workflow files of version 1.x and `project.openjammer` folders (`src/core/importOld.ts`). What cannot come along is listed in a report. The old file is only read.
- The old `PluginManifest` and `manifest_id` are not part of a patch. An interface type named `PluginManifest` is left in `src/engine/manifest.ts`; it draws controls. What an old project's node types mean is in `src/engine/oldNodeTypes.ts`.

## 3. What may change

Everything inside `core/` and `src/` that is not saved in a project. That includes:

- the lines of text the interface and the engine exchange, which start with `hello oj 1` ([core/docs/service.md, "The engine as a service"](../core/docs/service.md));
- the exports of a kind's module ([code-node-abi.md](code-node-abi.md)). No promise has been made that a kind written today builds with a later `oj`.

## 4. How a new ability arrives

A kind says what it needs in its `kind.oj`, one line each: `limit`, `latency`, and for a worker `needs`. A word `oj` does not know is refused.

## 5. When something does not fit

| Situation | What happens |
|---|---|
| A patch names an unknown kind | The patch is refused, with the kind named. Its file is unchanged. |
| A plugin is missing | A stand-in plays: an effect lets its sound through, an instrument is silent. |
| A plugin crashes | Its host process ends. Its nodes stop and the rest plays on. In a served patch it is started again by itself, a few times. |
| A kind crashes or takes too long | Its outputs hold, go silent or let the sound through, as each port says. The rest plays on. In a served patch it is started again by itself, a few times. |
| The sound of a plugin or a kind breaks for good (a filter that took in a value that is no number gives nothing else) | It is silence, never noise. After 0.1 seconds the plugin or the node counts as crashed, and a served patch starts it again. |
| The sound card drops out (a bad cable, a pull) | The patch plays on, and on the card again when it is back, no louder than it was. The top bar and Audio health count it apart from dropouts. |
| A controller drops out | Its held notes and pedal are let go. It plays again within a second of being back. |
| The engine ends in the middle of a recording | What was recorded up to the last moment is kept as a take when the project is opened again. |
| The engine ends while a song plays | The next one, started at once, plays on where the song would be by then, in time with whoever played on, with no count-in. Loops and the player's songs play on with it. When that one ends within five seconds too, the next stands where the song was. |
| The engine hangs and nothing sounds (Linux) | It ends itself after 10 seconds and is started again, as above. An engine that hangs but is still heard plays on. |
| The computer runs out of memory (Linux, systemd 253 or newer) | The kernel ends the process that holds the most. A plugin host ended that way counts as a plugin that crashed, and the page is loaded again; neither takes the engine with it. Not covered: `systemd-oomd`, where a desktop runs it, ends a whole unit, and the plugin hosts are in the engine's. |
| The desktop app crashes while it plays (Linux) | The engine plays on, with everything that is plugged in, and the app takes it over when it is opened again. The desktop says so and offers to stop the sound. An engine nobody comes back for ends after five minutes with no sound, no recording and nothing playing, and in any case 30 minutes after the last key played. Closing the app, or asking it to end, still ends the sound. The engine and its plugin hosts have a systemd unit of their own (`src-tauri/src/core_engine/scope.rs`), so it plays on also where the app was started as a service. On macOS and Windows a crash of the app is not covered. |
| The disk is full | An edit is made and heard, and everyone is told once. The patch file gets it as soon as there is room, looked at every two seconds and when the engine ends. |
| A pinned kind changed | The patch is refused until someone looks at it and pins it again. |

## 6. Taking a kind away

A shipped kind that is removed or renamed breaks every patch that names it. There is no automatic check for this yet. A patch can protect itself: `oj freeze` keeps the built kinds beside it ([core/docs/patch.md, "Freezing a patch"](../core/docs/patch.md#freezing-a-patch)).

## 7. Plugins built by others

There is no C interface for a prebuilt plugin of OpenJammer's own. Others can add:

- a CLAP, VST3 or AU plugin, run by `oj-plughost` in a process of its own ([plugins-hosting.md](plugins-hosting.md));
- a kind, given as source and built on the computer that plays it, or frozen with a patch.

## 8. When this changes

What is saved may gain something new. It does not lose what it can already hold.
