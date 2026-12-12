# oj-hosting — third-party plugin host

Hosts **VST2 / VST3 / CLAP** (and **AU** on macOS) plugins so professional users can run
their existing tools inside OpenJammer. It knows no engine: a loaded plugin is a
`HostedPlugin`. Two programs use it:

* `oj-plughost` (beside it in `core/`) runs it in a process of its own for the
  core's engine (`core/README.md`, "Plugins");
* the old app's `crates/ojhost` wraps a `HostedPlugin` as an `ojcore::DspInstance`
  registered under the `host.plugin` manifest id, and re-exports this crate's API
  to the desktop shell. That adapter is the only place hosting meets the old
  engine; this crate depends on none of its crates.

**NATIVE-ONLY** — never compiled to `wasm32`. **All of OpenJammer's C++ is
confined to this crate** (the JUCE backend); the rest stays Rust.

## Backends (feature-gated, like `ojfaust`)

| Build | Formats | Native deps | Notes |
|-------|---------|-------------|-------|
| **default (scaffold)** | none | none | `scan` returns empty; `load` is `Unavailable`. Always builds + tests with no toolchain and no network. |
| `--features clap-host` | CLAP | none (pure Rust) | Real CLAP hosting via [`clack`] (MIT). **Recommended path** in a CMake-less environment. |
| `--features juce` | VST3 (+ AU on macOS; + VST2 only with owner-provisioned SDK headers) | CMake + C++ (JUCE bundles the VST3 SDK) | JUCE 8.0.17 (tag `8.0.17-security`, commit `dabd5ad13cd869cba41046947fffc8e5ce5cd662`), fetched by `build.rs` via CMake FetchContent; a JUCE older than 8.0.12 fails the build. With `clap-host` too, one build hosts both: CLAP through clack, the rest through JUCE (`oj-plughost --features juce` does this for the core). **The desktop installers build it**; the default developer build and the PR checks do not. |

The scaffold default is deliberate: the descriptor marshalling, scan cache,
crash-blacklist, and the `HostedPlugin` handle are all fully present and
unit-tested without any heavy dependency. Turning on a feature only swaps the
*backend that actually opens a plugin*.

```rust
use oj_hosting::{scan, HostedPlugin, HostingBackend};
let found = scan(&[std::path::PathBuf::from("/path/to/plugins")]).unwrap();
// scaffold: empty; clap-host: real CLAP descriptors; juce: VST3/AU
```

## Out-of-process scanning posture

True OOP scanning (fork a child, probe one plugin, treat the child dying as
"bad") is the safest default but needs a second executable + IPC. **This unit
defers full OOP** and ships the two pieces that make in-process scanning
*recoverable*:

* **blacklist-on-crash** (`Blacklist`): a path is persisted to the blacklist
  *before* it is probed and removed *after* a clean probe — so a hard crash
  mid-probe leaves the path blacklisted and the next scan skips it. The same
  crash never kills two scans.
* **on-disk cache** (`ScanCache`): clean results are persisted, so a restart
  lists plugins instantly without re-probing.

The JUCE backend additionally uses JUCE's `PluginDirectoryScanner` +
dead-man's-pedal file, the same mechanism, and can later be promoted to genuine
OOP without changing the cache/blacklist file formats.

## Licensing posture

* **JUCE 8** — its modules are dual-licensed AGPLv3 or the commercial JUCE 8
  licence (JUCE's `LICENSE.md`); OpenJammer takes them under **AGPLv3**, which
  matches its own AGPL-3.0-only license, so no commercial JUCE seat is needed.
  JUCE's AGPL code carries no plugin exception: OpenJammer's Plugin Exception
  covers OpenJammer's code, not JUCE's (see `THIRD-PARTY-LICENSES.md`).
* **VST3 SDK** (Steinberg) — JUCE bundles it
  (`modules/juce_audio_processors_headless/format_types/VST3_SDK`). From JUCE
  8.0.11 on, that copy is under the **MIT license** (its `LICENSE.txt`; its
  README: "Licensing under GPLv3 and the Steinberg proprietary license is no
  longer available"); before, it was Steinberg's proprietary licence or GPLv3.
  That is why `cpp/CMakeLists.txt` pins JUCE 8.0.17 and refuses anything older
  than 8.0.12, the owner's floor for shipping. MIT asks for its copyright and
  permission notice in copies; using the "VST" name or logo is optional and, if
  used, follows Steinberg's usage guidelines. `VST3_SDK_DIR` still puts a local
  SDK ahead of the bundled one for a developer (with a CMake warning: its licence
  is not checked); the installers never set it.
* **The notices in the installers** — `bun run build:core-bundle` puts a
  `licenses/` folder in the core bundle, which installs as the app's
  `core/licenses/` resources: OpenJammer's `LICENSE`, `LICENSE-EXCEPTION.md` and
  `THIRD-PARTY-LICENSES.md`, and, when it builds JUCE in, `JUCE/` with the
  licence texts of the JUCE tree that was compiled: JUCE's `LICENSE.md`, the
  VST3 SDK's MIT `LICENSE.txt`, and those of FLAC, Ogg Vorbis and libvorbis,
  libpng, the IJG JPEG library, HarfBuzz, SheenBidi and zlib
  (`scripts/core-bundle-licenses.ts`). CMake records which tree it compiled
  (`ojhost-juce-source.txt`, which `build.rs` copies into its `OUT_DIR` as `juce-source.txt`), and the
  bundle fails when one of those texts is not in it. There is no licence screen.
* **VST2 SDK** (Steinberg, discontinued) — OpenJammer must **not vendor, mirror,
  or auto-download** VST2 headers. VST2 support is compiled only when an owner or
  local developer explicitly provides a legally obtained SDK/header checkout via
  `VST2_SDK_DIR` and opts in with `OJHOST_ENABLE_VST2=1`. Public release builds
  may advertise VST2 only when CI is provisioned with that private SDK input;
  otherwise the release must build VST3/AU and report VST2 as unavailable.
  This keeps source distribution clean while still allowing full VST2 support in
  owner-provisioned binaries.
* **CLAP** — **MIT**. No restrictions. Hosted by the pure-Rust `clack` path.

## Founder setup — to host a REAL plugin

### Option A: CLAP only, no C++ (fastest)

1. Build with the pure-Rust backend:
   `cargo build -p oj-hosting --features clap-host` (in `core/`)
   (or for the old app: `cargo build -p oj-tauri --features ojhost/clap-host`).
2. From the UI, call `scan_plugins(dirs)` with your CLAP directories, e.g.
   `~/.clap`, `/usr/lib/clap`, `/Library/Audio/Plug-Ins/CLAP` (macOS).
3. No extra system deps. CLAP only (no VST3/AU).

### Option B: JUCE host (VST2 + VST3 + AU)

1. Install CMake and a C++17 toolchain:
   `sudo apt-get install -y cmake build-essential` (Linux),
   Xcode command-line tools (macOS), or Visual Studio (Windows).
   Linux also needs JUCE's hosting deps:
   `sudo apt-get install -y libasound2-dev libfreetype6-dev libx11-dev`.
2. Build with the JUCE backend:
   `cargo build -p oj-hosting --features juce` (in `core/`), or for the core's
   plugin host `cargo build -p oj-plughost --features juce`, which hosts CLAP
   beside VST3/AU (or for the old app: `cargo build -p oj-tauri --features ojhost/juce`).
   The first build clones the pinned JUCE via CMake FetchContent (about 110 MB)
   and compiles it — expect several minutes.
3. **VST3**: nothing to provide: JUCE bundles the MIT VST3 SDK, and
   `JUCE_PLUGINHOST_VST3=1` is set in `cpp/CMakeLists.txt`. To build against a
   JUCE checkout you already have, set `OJHOST_JUCE_SOURCE_DIR=/path/to/JUCE`
   (it must be 8.0.12 or later; the build says so otherwise). To keep the JUCE
   build between clean cargo builds, set `OJHOST_JUCE_BUILD_DIR` to a folder of
   its own per target, as the installer workflows do.
4. **VST2**: provide a legally obtained VST2 SDK/header checkout outside the repo
   and set `OJHOST_ENABLE_VST2=1` plus `VST2_SDK_DIR=/path/to/sdk`. Do not commit
   the SDK or generated header copies.
5. **CLAP**: use Option A. `clap-juce-extensions` wraps JUCE plugins for CLAP but
   explicitly does not add CLAP hosting to JUCE.
6. Plugin directories (defaults vary by OS):
   * VST3: `~/.vst3`, `/usr/lib/vst3` (Linux) · `~/Library/Audio/Plug-Ins/VST3`,
     `/Library/Audio/Plug-Ins/VST3` (macOS) · `C:\Program Files\Common
     Files\VST3` (Windows).
   * VST2: `~/.vst`, `/usr/lib/vst`, `/usr/local/lib/vst` (Linux) ·
     `~/Library/Audio/Plug-Ins/VST`, `/Library/Audio/Plug-Ins/VST` (macOS) ·
     `C:\Program Files\VstPlugins`, `C:\Program Files\Steinberg\VstPlugins`,
     `C:\Program Files\Common Files\VST2` (Windows; plus 32-bit folders only if
     a same-architecture host is intentionally shipped).
   * AU (macOS): `~/Library/Audio/Plug-Ins/Components`,
     `/Library/Audio/Plug-Ins/Components`.

## The JUCE path in the installers

The desktop installers (`.github/workflows/release.yml`, `build-installers.yml`)
build it: the core's `oj-plughost` with `juce` (`OPENJAMMER_CORE_JUCE=1`) and the
old app with `plugin-host-juce`. VST3 on Windows, macOS and Linux, AU on macOS.
Both builds share one CMake build folder per target (`OJHOST_JUCE_BUILD_DIR`),
which the workflows cache, so a warm run neither fetches nor compiles JUCE.

What is verified and what is not:

* Linux: JUCE 8.0.17 compiles, and Dexed 0.9.8's and ChowKick 1.2.0's VST3
  pass `juce_vst3_oss_scan_and_lifecycle_smoke`; Dexed plays as a core node
  through `oj-plughost` (`a_real_vst3_instrument_is_a_node_like_any_other`).
  The nightly `juce-vst3-parity` lane runs the same, with the Dexed of
  `tests/fixtures/realworld-plugins.toml`: from its cache, or, when the cache
  is cold, downloaded from the manifest's URL by `scripts/ci/fetch-plugins.sh`.
  If that download (or its checksum) fails, the job fails at that step, before
  either check runs; the checks never skip.
* macOS and Windows: built only by the installer workflows, never run with a
  plugin here; AU has not been run at all. The platform link libraries in
  `build.rs` are the ones JUCE 8.0.4 needed; a newer JUCE that wants another
  framework or library shows up there as a link error.

[`clack`]: https://github.com/prokopyl/clack
