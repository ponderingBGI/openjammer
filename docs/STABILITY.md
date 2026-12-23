# The stability contract

What OpenJammer promises will not break, and what may change at any time.

> **Read this first.** This page was written for the old engine, which is deleted. [LICENSE-EXCEPTION.md](../LICENSE-EXCEPTION.md) defines the Plugin Interface by the names FROZEN-1, FROZEN-2 and FROZEN-3 below, and by §7. So the names and section numbers stay until the owner revises that file. Each section says what is left of it in the code today.

## 1. Two promises

| Surface | Promise |
|---|---|
| **What is saved**: a project, and the id of each node's kind | It keeps opening. |
| **What code inside the engine is written against** | It holds within one build only. |

## 2. The frozen surfaces

### FROZEN-1: the saved project

A saved project opens in later versions, and nothing in it is dropped without a word.

- **Today** a project is a patch: a text file of ops ([core/README.md, "A patch"](../core/README.md#a-patch)) and the files beside it that start with its name. A node names its kind by id, such as `audio.gain`.
- A patch that names a kind this computer does not have is refused with the kind's name (`unknown kind 'my.gone'`). Its file stays as it is. Only a plugin that is missing has a stand-in: its node keeps its wires, values and state, and plays again once the plugin is installed.
- The patch file carries no version number.
- **Projects of the old app** are imported: workflow files of version 1.x and `project.openjammer` folders (`src/core/importOld.ts`). What cannot come along is listed in a report. The old file is only read.
- The old `PluginManifest` and `manifest_id` are not part of a patch. An interface type named `PluginManifest` is left in `src/engine/manifest.ts`; it draws controls and reads old projects.

### FROZEN-2: the old engine's messages

`OjGraph`, `RtCommand`, `RtEvent`, `EngineFrame` and the `Event` envelope are deleted, with the crate that held them. The interface now talks to the engine in lines of text, which start with `hello oj 1` ([core/README.md, "The engine as a service"](../core/README.md#the-engine-as-a-service)). No promise has been made about those lines.

### FROZEN-3: the `DspInstance` trait

`DspInstance`, its hot path (`process`, `set_param`, `note_on`, `note_off`, `looper_action`) and its `extension(ExtId)` query are deleted. A node's code is now a kind: `kind.oj` for its ports and `kind.rs` or `kind.sig` for its sound ([core/README.md, "A kind"](../core/README.md#a-kind)). No promise has been made that a kind written today builds with a later `oj`.

## 3. What may change

Everything inside `core/` and `src/` that is not saved in a project. That includes the exports of a kind's module ([code-node-abi.md](code-node-abi.md)). The old closed list of primitives, `PrimitiveKind`, is no longer in the engine. The interface keeps the names to read old projects (`src/core/wire.ts`).

## 4. How a new ability arrives

The `abi` block of the old manifest is not read by the engine. A kind says what it needs in its `kind.oj`, one line each: `limit`, `latency`, and for a worker `needs`. A word `oj` does not know is refused.

## 5. When something does not fit

| Situation | What happens |
|---|---|
| A patch names an unknown kind | The patch is refused, with the kind named. Its file is unchanged. |
| A plugin is missing | A stand-in plays: an effect lets its sound through, an instrument is silent. |
| A plugin crashes | Its host process ends. Its nodes stop, the rest plays on, and it can be restarted. |
| A kind crashes or takes too long | Its outputs hold, go silent or let the sound through, as each port says. The rest plays on. |
| A pinned kind changed | The patch is refused until someone looks at it and pins it again. |

## 6. Taking a kind away

A shipped kind that is removed or renamed breaks every patch that names it. There is no automatic check for this yet. A patch can protect itself: `oj freeze` keeps the built kinds beside it ([core/README.md, "Freezing a patch"](../core/README.md#freezing-a-patch)).

## 7. Plugins built by others

There is no C interface for a prebuilt plugin of OpenJammer's own. Others can add:

- a CLAP, VST3 or AU plugin, run by `oj-plughost` in a process of its own ([plugins-hosting.md](plugins-hosting.md));
- a kind, given as source and built on the computer that plays it, or frozen with a patch.

The Faust and WebAssembly nodes of the old engine are gone.

## 8. When this changes

What is saved may gain something new. It does not lose what it can already hold.
