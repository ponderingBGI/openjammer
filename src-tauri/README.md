# The desktop app (`oj-tauri`)

A Tauri window around the interface in `src/`. The sound comes from the engine in `core/`: the app starts `oj serve` in a process of its own and hands the page its address. No sound and no edit of a patch passes through the app.

How it finds and runs the engine, what it serves and what happens when it crashes: [core/README.md, "In the desktop app"](../core/README.md#in-the-desktop-app).

## Files

| Path | What |
|---|---|
| `src/lib.rs` | the window and the list of commands the page may call |
| `src/core_engine/` | finding `oj`, starting it, watching it, starting it again; projects, the sound choice, allowing workers and written kinds, installing Rust for the agent |
| `src/ai.rs`, `src/bridge.rs` | running the agent (Pi) and passing its tool calls to the page |
| `src/sandbox.rs` | the agent's file jail (Linux only) |
| `src/auth.rs` | which provider pays for the agent |
| `src/updater.rs`, `src/update_gate.rs`, `src/backup.rs` | updates, the rule that nothing is installed while sound plays, and going back |
| `src/logging.rs`, `src/fs.rs` | the log file, and saving files so that a crash leaves them whole |
| `tauri.conf.json` | the app's settings |
| `tauri.core.conf.json` | adds the engine to an installer |
| `capabilities/` | what the page may ask of Tauri |

## Run and build

From the root of the repository. Set-up is in [CONTRIBUTING.md](../CONTRIBUTING.md#native-desktop-tauri).

```bash
bun native          # builds the engine, then opens the app; edits to src/ show at once
bun native --all    # hosts VST3 and AU too
just shell          # format, clippy and tests
```

`just shell` needs the folder `src-tauri/binaries`; an empty one will do.

An installer, as the release makes it but unsigned:

```bash
OPENJAMMER_CORE_JUCE=1 bun run build:core-bundle   # leave the variable out for CLAP only
bun run tauri build --config src-tauri/tauri.core.conf.json
```

## The agent

Pi has no permission system, so the app treats it as untrusted.

- It works in `~/.openjammer/agent/` and starts with an empty environment, plus the key of the provider the person chose.
- On Linux its files are held to that folder and the project by the kernel. On Windows and macOS only its permission extension (`pi-extensions/permission-gate`) does this. The person can turn the jail off.
- Its tool calls go to the page, which applies them as edits with undo: [docs/agent-tools.md](../docs/agent-tools.md).

The app carries its own Pi, built by `bun run build:pi-runtime` and only when it is out of date.

| Variable | Effect |
|---|---|
| `OJ_DEV_SKIP_PI=1` | `bun native` does not build Pi |
| `OPENJAMMER_PI_BIN` | the Pi to run instead |
| `OPENJAMMER_AI_KEY_VAR` | the name of the variable that holds the key |
| `OPENJAMMER_OJ` | the `oj` to run instead |
| `OPENJAMMER_CORE_DEVICE` | the sound device; `null` plays nothing |
| `OJ_LOG` | how much is logged, such as `core=debug,info` |

The tests use a stand-in for Pi, so they need neither Pi nor a key.

## Releases

See [docs/ARCHITECTURE.md](../docs/ARCHITECTURE.md#ci-and-releases).
