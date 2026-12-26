# The desktop app (`oj-tauri`)

A Tauri window around the interface in `src/`. The sound comes from the engine in `core/`: the app starts `oj serve` in a process of its own and hands the page its address. No sound and no edit of a patch passes through the app.

How it finds and runs the engine, what it serves and what happens when it crashes: [core/docs/canvas.md, "In the desktop app"](../core/docs/canvas.md#in-the-desktop-app).

## Files

| Path | What |
|---|---|
| `src/lib.rs` | the window and the list of commands the page may call |
| `src/core_engine/` | finding `oj`, starting it, watching it, starting it again; projects, the sound choice, allowing workers and written kinds, installing Rust |
| `src/folders.rs` | the person's own sample and song folders: picked in the system's dialog, listed and read for the library, and nothing beside them |
| `src/chatgpt.rs` | signing in with ChatGPT: the way through the browser, renewing it, the keychain |
| `src/assistant/` | the person's own Claude Code, Codex, Pi or Antigravity, run for the page: finding and starting it, how far it may reach, the tools it gets, the ears it hears with, the calls it holds, and what it knows of the person |
| `src/agent_program.rs` | what an agent outside the app (Claude Desktop) needs to reach it |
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

An installer, as the release makes it but unsigned:

```bash
OPENJAMMER_CORE_JUCE=1 bun run build:core-bundle   # leave the variable out for CLAP only
bun run tauri build --config src-tauri/tauri.core.conf.json
```

| Variable | Effect |
|---|---|
| `OPENJAMMER_OJ` | the `oj` to run instead |
| `OPENJAMMER_CORE_DEVICE` | the sound device; `null` plays nothing |
| `OJ_LOG` | how much is logged, such as `core=debug,info` |

## Releases

See [docs/ARCHITECTURE.md](../docs/ARCHITECTURE.md#ci-and-releases).
