# Trust

## Trust: pinning kinds

A kind is code, and a kind folder can change after you looked at it. `oj pin song.oj` writes `song.oj.pins`: every kind the patch uses that is made of files, each with the hash of everything in its folder. It includes the kinds inside a kind made of a patch and the converters the compiler puts on wires. From then on a pinned kind that is no longer that version does not run: `oj check`, `oj render` and a served patch all refuse, and name the kind. Look at what changed, then run `oj pin` again. Keep the pins file with the patch when you give it to someone. A pinned kind is built from the source that was checked, and a built module in `kinds/.cache` is used for it only if this computer built it from that source (it keeps a list in `~/.cache/openjammer/built`, and builds in a folder of its own beside it); any other is built again.

The trust mode says what has to be pinned. It is the word in `OJ_TRUST`, or in `~/.config/openjammer/trust`:

| Mode | A kind runs when | Unconfined builds and workers |
|---|---|---|
| `open` (the default) | it is there; pins are kept when the patch has them | allowed, with a note |
| `cautious` | it is a shipped kind, or it is pinned; a plugin when its file is allowed with `oj grant` | refused |
| `locked` | it is pinned; never a plugin | refused |

A locked computer runs other people's patches and decides nothing itself: `oj pin` and `oj grant` are refused there, so pins and the list of allowed workers come from someone who looked. A kind that a served patch writes itself, a group or a change made inside one, is pinned by the engine as it writes it when the patch pins that kind or the mode is cautious, and refused in locked mode. The engine changes and pins such a kind only when its files are still the version pinned (and, in cautious mode, only when it is pinned at all): a kind changed from outside since it was pinned is refused until someone looks at it and runs `oj pin` (see [Groups](groups.md#groups-making-one-from-nodes)). A word that is not a mode stops `oj` instead of falling back to open.

Pins say a kind is the one that was looked at. They do not say who made it: signed kinds are not built yet.

## Written kinds

A kind whose id starts with `made.` and whose folder holds `kind.sig` (see [A kind written in kind.sig](kinds.md#a-kind-written-in-kindsig)) or `kind.rs` is code someone wrote, often an assistant, so it runs only once the person allowed this exact version of it, in the grants file a worker's grant goes in: `oj grant made.wobble song.oj`. Until then `oj render` refuses the patch with how to allow it, and a served patch plays on with the node quiet, or its sound passing through untouched for an output with `fail=bypass`, and says `failed node '<node>' waits: ...`. An edit is a new version, which waits for a grant of its own; a program that does not build says why before it asks. A written kind runs only what `oj` compiled from the version allowed: a module in `kinds/.cache` is taken for it only when this computer's list of builds says it built that module from that version (otherwise its source is compiled again and the cached file replaced), and a module built ahead of time is never taken. Frozen, the kind is a version of its own, its source together with the `kind.wasm` beside it, allowed again; what runs is still compiled from that source, never the `kind.wasm`. `oj build --out` writes the module of a written kind only once it is allowed here, since a page has no grants to ask, and takes away the module an earlier build left in that folder when it is not, or when the source does not compile; each source is read once, so the version allowed is the one written. One run of a written kind's node may take 5 ms, not 0.1 s, where the sound waits for it: that deadline, not the language, is what stops a slow one, since a `kind.rs` may loop for ever. The locked mode refuses the grant, as for a worker. A written `kind.rs` gets all of this, and the build limits every `kind.rs` has (see [What the engine guarantees](../README.md#what-the-engine-guarantees)); it needs a Rust compiler, and has no crates: it is one file with the prelude, built with `rustc` alone. A written kind has one source: a folder with both `kind.sig` and `kind.rs` is refused.

`oj grant --revoke <kind>` takes back every grant of a kind, whatever its version, in every trust mode: in a turn of its own and replaced in one step, as a grant is written. A served patch notices within a look at the files (150 ms) and the node stops at the next block, whatever else keeps the patch from being built again: an edit of this kind or of another that does not build, a pin that refuses an edit, a patch file that does not read, a kind of the patch that is gone. The revoke is applied to the plan that plays, not only to a new one. With `--json` it says `{"kind":...,"revoked":<lines taken out>,"grants":...}`.

## Allowing a worker from an app

`oj grant` is the one place a yes for a worker is recorded. An app that has no terminal (the desktop app) asks the person in a window of its own and runs `oj grant` for them; a page never allows anything for itself, since it can neither run `oj` nor write the grants file.

```bash
oj grant picture.codex song.oj --show --json            # the facts to show, nothing allowed
oj grant picture.codex song.oj --version <hash> --json  # allow exactly the version that was shown
```

`--show` says what `oj grant` would allow and allows nothing (for a plugin kind `--show`, `--json` and `--version` are refused, and nothing is allowed; a kind in the sandbox answers `{"kind":"<kind>","worker":false,"written":false,"allowed":true}`); with `--json` it is one object: `kind`, `worker` and `written` (whether it is a worker or a written kind), `version` (the hash the yes is tied to), `dir`, `program` (the worker's command), `needs` (each line with `line`, `what` and `detail`, and for `needs program` where it is found now: `found`, `file`, `reads`, and `runner` for a script, or `"found":null`), `sends`, `costs`, `resume` when the kind says it, `allowed` and `grants` (the file the yes goes in). `--version <hash>` allows the kind only when it is still that version, and writes exactly that version, so that a kind changed after the window showed it is refused (`no longer the version that was shown`) and shown again. The grants file is changed in a turn of its own and replaced in one step, so two `oj grant` at once both keep their line and a served patch that watches it never reads half of it. A served patch notices the new grant without a restart (see [The engine as a service](service.md)).

## Kinds built ahead of time

An installed app carries the shipped kinds built, so that it plays with no compiler on the computer:

```sh
oj prebuilt build prebuilt    # a <kind>.wasm for every shipped kind built from source, and an index
oj prebuilt check prebuilt    # which shipped kinds the folder lacks or holds stale modules of
```

- **Where.** `oj` reads the folder in `OJ_PREBUILT`, else `prebuilt` beside the shipped `kinds` (in `OJ_HOME`; else in `share/` beside the folder `oj` is in, as an unpacked `oj-<version>/bin/oj` has them; else `core/prebuilt` in a checkout, which git ignores). The desktop installers build it (`bun run build:core-bundle`); it is not kept in git.
- **What is in it.** `index` starts `oj prebuilt 1` and `interface <n>`, then a line `kind <id> <key> <sha-256 of the module>` for each kind. The key is the hash of everything the module is made from: the interface, the prelude, the manifest, the source and the wrapper `oj` puts around it.
- **When it is used.** For a shipped kind (one found in the shipped `kinds` folder, not a kind of the same name anywhere else), `oj` takes the module when the key of the source it would build now is the one in the index and the module's hash is the one listed, before its cache and before the compiler. Otherwise it builds the kind as before: a developer's edit is built and heard. With neither a matching module nor a compiler, the kind is refused at once and the message says why (no module, edited, not a shipped kind, pinned, or a module that is not the one listed).
- **Compiled before it is asked for.** `oj serve` turns the modules of this folder into machine code beside the engine as soon as the patch plays, one after another. So the first node of a kind put into a patch that plays holds the engine for a few milliseconds, not the 40 to 95 that compiling it takes, which the card does not wait for. A kind that is not in the folder is compiled when a node asks for it.
- **Pinned kinds.** A kind a patch pins (or that the trust mode holds) never runs from this folder: as with the cache, it runs only from a module this computer built from the version that was looked at, or from a frozen patch. On a computer with no compiler, freeze such a patch where there is one.
- **The check.** `oj prebuilt check` compares keys and hashes, not the bytes the compiler would make, so it needs no compiler and does not depend on two builds being identical. It fails when a kind has no module, when its source changed since it was built ahead, when a module is not the one listed, or when the folder lists a kind that is not shipped.
- **Trust.** A prebuilt module is as trusted as the `oj` beside it: both come from the installer. It is checked against its index, but the index is not signed. It runs in the same sandbox as any other kind.
