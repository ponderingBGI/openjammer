# Plugins

The desktop app hosts plugins that are installed on the computer. A plugin is a node like any other: its sound is wired, and each of its parameters is an input. How it works, in full: [core/docs/plugins.md, "Plugins"](../core/docs/plugins.md).

| Format | Where | State |
|---|---|---|
| CLAP | Windows, macOS, Linux | in every build; tested on every pull request with the test plugins in `core/oj-plugtest`, and every night with the plugins below |
| VST3 | Windows, macOS, Linux | in the installers and in `bun native --all`; run on Linux only |
| AU | macOS | in the installers and in `bun native --all`; built, never run |
| VST2 | | the engine does not host it |

A page in a browser hosts no plugins.

## What you can rely on

- **A crash stays small.** Plugins run in a process of their own, `oj-plughost`. When one crashes or hangs, its nodes stop: an effect lets its sound through, an instrument is silent. The rest of the patch plays on, and Restart starts it again.
- **A late plugin does not hold up the sound.** A block that is not ready in 2 ms is let through or silent, and counted.
- **A scan cannot break the app.** Each file is opened by a process of its own. One that crashes is left out, with the reason, and is not tried again until it changes or you ask.
- **A missing plugin loses nothing.** Its node keeps its wires, values and state, and plays again once the plugin is installed.
- **What you do in it is kept by itself**: a preset, a sample, every setting. There is nothing to save. A control turned in its editor is an edit like any other, with undo.
- **Its latency is made up for**, so the mix stays in time.
- On Linux 6.2 or newer the host process is also confined: it reads only the system and the plugin's own folder and opens no network connection.

Editors open in a window of their own, and the sound plays on while they do.

## The plugins tested every night

They are listed with their versions, licences and hashes in [`realworld-plugins.toml`](../core/oj-hosting/tests/fixtures/realworld-plugins.toml): Surge XT, ChowMultiTool and ChowKick, as CLAP on Linux. Surge XT's VST3 is also played as a node.

To add one: take a numbered, freely shared release (a rolling nightly build is deleted when the next one comes) with a Linux x86_64 CLAP, add it to that file with its SHA-256 and licences, then run

```bash
OJ_PLUGIN_IDS=your-id scripts/ci/fetch-plugins.sh
OJ_REALWORLD_PLUGINS=1 OJ_PLUGIN_IDS=your-id cargo test --manifest-path core/Cargo.toml -p oj-hosting --features clap-host --test realworld -- --nocapture
```

## When something is wrong

- **A plugin is not listed.** Install it in a standard folder and press Re-scan. The panel lists the files that were left out and why.
- **VST3 or AU is not found.** `oj-plughost formats` prints what a build hosts. A plain `bun native` hosts CLAP only.
- **A track went silent.** Its plugin stopped. Its node says so and offers Restart.
- **Its files are out of reach.** The confined host on Linux reads and writes the plugin's own home, and the folders well-known plugins share with other programs ([core/README.md](../core/README.md#plugins), A plugin's home). It cannot read a sample library or presets kept elsewhere. `OJ_PLUGINS_UNCONFINED=1` lets it.
