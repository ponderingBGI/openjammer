# oj-hosting: the plugin host

Scans for plugins, loads them and runs them: CLAP, VST3, and AU on macOS. `oj-plughost` (beside it in `core/`) runs it in a process of its own for the engine. What that means for a patch: [core/docs/plugins.md, "Plugins"](../docs/plugins.md). It is never compiled to WebAssembly, and it holds all of Openjammer's C++.

## Builds

| Build | Hosts | Needs |
|---|---|---|
| default | nothing: a scan is empty and loading says it is unavailable | nothing |
| `--features clap-host` | CLAP, through [clack](https://github.com/prokopyl/clack) | nothing |
| `--features juce` | VST3, and AU on macOS | CMake and a C++17 compiler; fetches JUCE (about 110 MB) |

`oj-plughost` always has `clap-host`. Its feature `juce` adds the other two:

```bash
cd core
cargo build -p oj-plughost                    # CLAP
cargo build -p oj-plughost --features juce    # and VST3, AU
cargo test  -p oj-hosting                     # the default build
cargo test  -p oj-hosting --features clap-host
```

For JUCE on Linux, install `cmake build-essential libasound2-dev libfreetype6-dev libx11-dev`. On macOS install the Xcode command-line tools, on Windows Visual Studio with C++.

| Variable | Effect |
|---|---|
| `OJHOST_JUCE_SOURCE_DIR` | use this JUCE instead of fetching one; it must be 8.0.12 or later |
| `OJHOST_JUCE_BUILD_DIR` | keep the JUCE build in this folder, one per target |
| `VST3_SDK_DIR` | use this VST3 SDK before JUCE's own; its licence is not checked |
| `OJHOST_ENABLE_VST2=1` with `VST2_SDK_DIR` | compile VST2 in, from an SDK you hold the rights to |

VST2 is not a kind of the engine: it does not look for VST2 files. Never commit the SDK.

## Scanning

A file is written to the blacklist before it is opened and taken off after, so one that crashes the scan is skipped the next time. Clean results are kept in a cache. The engine does more: it opens each file in an `oj-plughost probe` of its own.

## Licences

- **JUCE 8** is taken under the AGPLv3, which fits OpenJammer's own. OpenJammer's Plugin Exception covers OpenJammer's code, not JUCE's.
- **The VST3 SDK** that JUCE bundles is under the MIT licence from JUCE 8.0.11 on; before, it was not. So `cpp/CMakeLists.txt` pins JUCE 8.0.17 and refuses anything older than 8.0.12. Using the VST name or logo follows Steinberg's guidelines.
- **CLAP** and clack are under the MIT licence.
- **The VST2 SDK** is discontinued. OpenJammer does not carry, mirror or download it.
- **The installers carry the texts.** `bun run build:core-bundle` puts them in `licenses/`: OpenJammer's own, and with JUCE built in, those of JUCE and of each library it compiles, read from the JUCE tree that was compiled (`scripts/core-bundle-licenses.ts`). The build fails when one is missing.

## What has been run

- **Linux:** the VST3 builds of Dexed 0.9.8 and ChowKick 1.2.0 load, play and close, and Dexed plays as a node. The nightly job `juce-vst3-parity` repeats this with Dexed.
- **macOS and Windows:** JUCE is built by the installer workflows and has never been run with a plugin. AU has not been run at all.
