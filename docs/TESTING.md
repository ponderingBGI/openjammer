# Checks on real hardware

CI has no sound card, no controller and no plugin editor. Check these by hand before a release, on Windows, macOS and Linux.

Get a build: `bun native --all` from the source, or run the workflow "Build installers (on demand)" and download its files.

## Without hardware

```bash
cd core
cargo run --release -p oj -- render examples/wobble.oj --seconds 8 --out wobble.wav
cargo run --release -p oj -- bench 1000
```

The first prints the peak, which must not be 0. Listen to the file. The second prints how long a block of 1,000 nodes takes. `bash scripts/ci/render-twice.sh` renders one patch twice and compares the bytes, as CI does on Windows and macOS.

## 1. Latency

1. Settings, Audio: choose the interface. The app runs 5 ms ahead of the card, and 10, 20 or 40 ms once the sound dropped out three times within 20 seconds; turn on Low latency to hold it at 5 ms.
2. Play for ten minutes. Audio health must count no underruns.
3. Run a cable from an output to an input, play a click and record it. The distance between the two is the round trip.

From a terminal, with a build that has sound cards:

```bash
cd core
cargo run --release -p oj --features cpal,midir -- devices
cargo run --release -p oj --features cpal,midir -- serve song.oj --device "USB Audio" --latency 10
cargo run --release -p oj -- tell song.oj audio
```

The last line answers with `latency_ms`, `period`, `underruns` and `longest`. Write down the numbers with the interface, driver and system. None has been measured on a real card yet.

## 2. Playing

- Wire keys, an instrument, an effect and an output. Play from the computer's keys and from a controller.
- Record, layer, undo and clear in a looper. Record a take. Load a WAV into a sampler.
- Pull out the interface while a note sounds, then plug it in again. The patch must play on.

## 3. Plugins

Re-scan in the Plugins panel. Add one effect and one instrument. Open each editor, pick a preset in it and close the app without closing the editor. Open the project again: the sound must be the same. AU has never been run; VST3 has only been run on Linux.

## 4. The agent

Ctrl+K at a node, type or hold and talk. Sign in where it asks, and the ask goes off by itself. One Ctrl+Z takes back what it did. How it works: [agent-tools.md](agent-tools.md).

## 5. Two computers

Link two desktop apps (Share, "Another computer"). Edit on both. Both must end with the same patch.
