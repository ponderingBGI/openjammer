# Architecture

OpenJammer is an engine and an interface.

- **The engine is `core/`**, a Rust workspace of its own. Its command `oj` checks, edits, renders and serves patches. A patch is a text file of nodes and wires. Each node runs a kind: a small WebAssembly module in a sandbox.
- **The interface is `src/`**, one React app. It talks to the engine in lines of text.

| Where it runs | The engine | How the interface reaches it |
|---|---|---|
| Desktop app | `oj serve`, a process beside the app | a WebSocket on this computer |
| Browser | `core/oj-web`, a WebAssembly module in an AudioWorklet, and once more in a worker that makes the pictures | a message channel with the same lines |

Plugins (CLAP, VST3, AU) run in a third process, `oj-plughost`, in the desktop app only. Live video runs in a process a node, `oj-video`, also there only, and Ableton Link in `oj-link`.

## Where things are

| Path | What |
|---|---|
| `core/` | the engine; its crates are listed in [core/README.md](../core/README.md#layout) |
| `src/core/` | the interface's side of the engine: the session, the projection of a patch onto the canvas, the engine in a page (`web/`), the importer of old projects |
| `src/components/`, `src/store/` | the canvas, panels and timeline, and their state (Zustand) |
| `src/ai/` | asking on the canvas, typed or spoken, and the way in for an agent outside the app |
| `src-tauri/` | the desktop app: it starts and watches the engine, keeps projects and updates itself ([README](../src-tauri/README.md)) |
| `packages/` | design tokens (`oj-tokens`), components (`oj-ui`), the Figma plugin |
| `apps/docs/` | the docs site, with a lockfile of its own |
| `scripts/oj/` | the developer command, `bun run oj` (not the engine's `oj`) |

What goes where: [BOUNDARY.md](BOUNDARY.md).

## Build, run, test

```bash
bun install
bun run oj setup            # once: Rust and the system's libraries
bun native                  # the desktop app; builds the engine first
bun native --all            # with VST3 and AU too (needs CMake; the first build is long)

bun run build:core-web      # the engine for a page, into public/core-web
bun dev                     # the page; without the line above it says "No engine"

just web                    # types, lint, tests and build of the interface
just core                   # format, clippy and tests of the engine
just shell                  # the same for the desktop app
```

Without `just`, run the lines in the [justfile](../justfile).

## CI and releases

Pull requests go to `canari`. `.github/workflows/ci.yml` runs the jobs a change needs, and `Merge gate` is the one required result of them.

| Workflow | What it does |
|---|---|
| `canary.yml` | on a push to `canari`: signed installers, published as a prerelease (`v0.0.2-canari.1`) |
| `linux.yml` | on a push to `canari`: the app for Linux alone, minutes after the merge, always at `releases/download/canari-linux/OpenJammer-linux-x86_64.tar.gz` (and `.deb`) |
| `promotion-pr.yml` | keeps one pull request open from `canari` to `main` |
| `release.yml` | when that is merged: sets the version, tags, builds and publishes the installers |
| `nightly.yml` | real plugins, and the crash test of saving files |

The desktop app updates itself on Windows, and on Linux as an AppImage. On macOS that is off until the build is notarized (feature `apple-notarized`, [OWNER-PROVISIONING.md](../OWNER-PROVISIONING.md) §4). An update waits until nothing plays. More: [channels and versions](../apps/docs/src/content/docs/build/internals/channels-and-versions.md).

## Known gaps

- What the engine cannot do yet: [core/README.md, "Not built yet"](../core/README.md#not-built-yet).
