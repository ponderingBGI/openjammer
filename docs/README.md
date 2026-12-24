# OpenJammer documentation

- [AGENTS.md](../AGENTS.md): how to work here. Read it first.
- [PRODUCT.md](../PRODUCT.md): who plays OpenJammer and why.
- [DESIGN.md](../DESIGN.md): the visual system.
- [CONTRIBUTING.md](../CONTRIBUTING.md): set-up, pull requests and sign-off.

## The engine

- [core/README.md](../core/README.md): the engine, `oj`, with one file for each subject in `core/docs/`: patches, kinds, the service, sound, plugins, the timeline.
- [core/SKILL.md](../core/SKILL.md): the same for coding agents, shorter.
- [ARCHITECTURE.md](ARCHITECTURE.md): the parts of the repository, how to build and test them, how it is released.
- [BOUNDARY.md](BOUNDARY.md): what goes in the engine, in a kind, in the desktop shell and in the page.
- [browser-core.md](browser-core.md): the engine in a browser page.
- [devices.md](devices.md): MIDI devices, from plugging one in to playing it.
- [plugins-hosting.md](plugins-hosting.md): CLAP, VST3 and AU.
- [code-node-abi.md](code-node-abi.md): what the WebAssembly module of a kind exports.
- [STABILITY.md](STABILITY.md): what may not break.

## The interface

- [shell.md](shell.md): the app around the canvas.
- [history.md](history.md): every step of a project, and going back to any of them.
- [node-standards.md](node-standards.md): the face of a node.
- [bundled-cables.md](bundled-cables.md): several wires drawn as one.
- [timeline.md](timeline.md): the song.
- [agent-tools.md](agent-tools.md): what the Ctrl+K agent can call.
- [design-figma-handoff.md](design-figma-handoff.md): code, claude.ai/design and Figma.

## Checks

- [TESTING.md](TESTING.md): what to check on real hardware.
