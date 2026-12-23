---
title: How the sound keeps running
description: What the engine does so that an edit, a slow plugin or a crash is not heard as a gap.
sidebar:
  order: 1
---

A sound card asks for the next piece of sound at a fixed pace. If it is not ready in time, you hear a gap.

## The engine runs ahead

On the desktop the engine makes blocks of 64 frames and puts them in a buffer that the card reads. It runs 40 ms ahead, 10 ms with **Low latency** on, and 3 ms at the least. The card's own callback only copies what is ready. It takes no lock, makes no memory and never waits.

If the buffer runs dry the card plays silence, and the engine counts it and says so.

In a browser the engine runs in the audio thread itself, one block at a time.

## A block makes no memory

Everything a patch needs is set aside when the patch is compiled. An edit is compiled beside the running patch and takes over between two blocks. Nodes that are still there keep their state.

A loop of wires is refused when the patch is compiled, so the order of work is always known.

## A part that fails stays small

- **Each kind runs in a sandbox** with no way out: no files, no network, no clock. One that crashes, or takes too long, is stopped. Its outputs hold, go silent or let the sound through, and the rest plays on.
- **Plugins run in another process.** One that crashes takes only its own nodes with it. One that is late is not waited for.

## The same samples each time

A patch rendered twice gives the same bytes. CI checks this on Windows and on macOS with Apple silicon, and the engine's tests check it on Linux. The engine's own maths goes through the `libm` crate, not the system's, because systems round differently; `clippy.toml` refuses the others.

The full text: [What the engine guarantees](https://github.com/PonderingBGI/openjammer/blob/main/core/README.md#what-the-engine-guarantees).
