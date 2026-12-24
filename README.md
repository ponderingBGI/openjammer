<div align="center">

# OpenJammer

### Patch instruments and effects on a canvas, then play live.

**A node-driven instrument — not a web app, not a dashboard.** One Rust engine
([`core/`](core/README.md)) runs native on the desktop and compiled to WebAssembly in your browser.

[![License: AGPL-3.0](https://img.shields.io/badge/License-AGPL%20v3-blue.svg)](LICENSE)
[![Version](https://img.shields.io/badge/version-0.0.0-orange.svg)](package.json)
[![Docs](https://img.shields.io/badge/docs-living%20reference-17a750.svg)](https://ponderingbgi.github.io/openjammer/)
[![PRs Welcome](https://img.shields.io/badge/PRs-welcome-brightgreen.svg)](CONTRIBUTING.md)
[![CodSpeed](https://img.shields.io/endpoint?url=https://codspeed.io/badge.json)](https://app.codspeed.io/ponderingBGI/openjammer?utm_source=badge)

</div>

---

## Get OpenJammer

|  ▶ Play now in your browser  |  ⬇ Download the desktop app  |  📖 Read the docs  |
|---|---|---|
| Zero install — open it and start. The latency is what your browser gives. | The full instrument, with CLAP / VST3 / AU plugins. The engine runs **5 ms** ahead of the sound card, and further only when the computer needs it. | A living reference: guides, the node catalog, audio setup, and the architecture. |
| **[→ openjammer.app](https://openjammer.app)** | **[→ Download](https://openjammer.app/download)** · [all builds on GitHub](https://github.com/ponderingBGI/openjammer/releases/latest) | **[→ ponderingbgi.github.io/openjammer](https://ponderingbgi.github.io/openjammer/)** |

> New here? **Play in the browser first** — it's the whole instrument with nothing to
> install. Reach for the desktop app when you want the lowest latency or to host your own
> VST3 / AU / CLAP plugins. OpenJammer is an early release — expect rough edges, and on
> first launch you may need to allow an unsigned app
> ([install notes](https://ponderingbgi.github.io/openjammer/play/install/)).

### The first key

OpenJammer opens on a canvas with a keyboard, a synth and a speaker, already wired, and an
empty timeline docked below. Press `Z` and it is a note. Press **Record** and what you play
lands on the timeline. Nothing is asked first. See [docs/shell.md](docs/shell.md).

---

## What it is

OpenJammer is an **instrument**, and an instrument is judged by how it *feels*. Two
beliefs carry the whole project:

- **Perception is the medium.** A musician feels latency in their fingers and hears a
  glitch before they read a spec. So the audio thread never blocks and editing never drops a
  sample. The aim is under 5 ms from key to sound, where the software disappears and only
  the music is left. The desktop app runs 5 ms ahead of the sound card, and further when the
  sound drops out. On Linux it plays an interface you choose by name directly: on the one
  measured, a MOTU M4, sound took 4.6 ms from its input through a simple patch to its output.
- **A minimal core, made infinite by everyone.** The core stays small; *every*
  instrument, effect, AI-authored DSP node, and hosted plugin is community territory
  behind one shared contract. When in doubt, it's a plugin — and every user makes it
  their own.

And one guiding star: **build the set on the canvas, bind it to your hands, play without
looking.** The node canvas is the instrument — simple blocks you put together into
anything, with your own plugins, samples and loops. Then every knob, pad and button on
your MIDI hardware can take any control or any verb, and the monitor goes dark.

What you get:

- 🎹 **Twenty-eight recorded instruments** (piano, guitar, strings, brass, winds, drums…), found by
  the names people have for them. In a browser a sound is fetched once, then kept.
- 🤖 **A Ctrl/Cmd+K AI co-pilot** in the desktop app that builds graphs *and* reads your on-device logs +
  audio diagnostics to fix "there's no sound" — reversibly, undone with plain Ctrl+Z.
- 🩺 **Built for the stage** — an on-device DevLog and one-screen Audio-health readout; a
  panic-safe boundary keeps your audio playing if the UI ever glitches.
- 🎛️ **Bring your own sound** — samples, SoundFonts, nodes you write yourself, and, in the
  desktop app, your installed CLAP/VST3 plugins.
- 🔁 **Layer-based looping** — stack loops as layers, with per-layer mute/delete/effects.
- 🎼 **A real on-canvas DAW** — arrange clips, edit MIDI in the piano roll, mix and
  automate tracks, record, and export WAV or FLAC from the same song.
- 📴 **Offline-capable PWA** — works after first visit, no external API calls.

## The look

OpenJammer is meant to read as **a real instrument**, not a dashboard. The canvas is a
calm warm neutral under a faint dot grid; nodes are white cards with hairline edges and
soft layered depth, and their ports are recessed **socket wells inside the body** — the
same shape your hand already knows from a patchbay — labelled in small uppercase mono.
Colour is spent only on signal, state and selection, so the loudest thing on screen is
always the patch. Controls have weight: buttons compress, knobs resist, keys spring back.
And **only live audio glows** — cables thicken and brighten with the signal actually
passing through them, meters read the real level, and nothing else in the interface glows,
ever.

Two themes ship, **Light** and **Dark**, and they are pure value swaps of the same tokens —
so a community skin is exactly the same shape as a built-in one. Type is **Outfit** for the
UI and **JetBrains Mono** for anything exact; UI text never goes below 13px, and both themes
are held to WCAG contrast floors by a test that reads the token files directly.

For who plays this and why, see **[PRODUCT.md](PRODUCT.md)**; for the visual system in
full — tokens, components, named rules, and the measured accessibility floors — see
**[DESIGN.md](DESIGN.md)**.

## The DAW

The timeline is docked below the canvas; **Tab** opens and closes it. It includes clip and range editing, a shared-clock
piano roll, track levels and playback automation, MIDI/native-audio recording, section and
loop markers, live preview, project persistence, and finished-file export. Humans and the
Ctrl/Cmd+K agent use the same reversible song verbs, so every change is visible and one
Ctrl+Z away.

See **[docs/timeline.md](docs/timeline.md)** for the full editing contracts, export paths,
agent parity, and the honest remaining gaps (comping UI, Write/Touch capture, stems).

## Hosted plugins

The desktop app hosts CLAP plugins in every build, and VST3 and AU (macOS only) in the
installers. CLAP is tested on every pull request, VST3 on Linux only, and AU has never been
run. A page in a browser hosts none. Plugins run in a process of their own, so a crash stays
small: the plugin's nodes stop, the rest of the patch plays on, and Restart starts it again.
Its editor opens in a window of its own.

See **[docs/plugins-hosting.md](docs/plugins-hosting.md)** for what you can rely on, the
plugins tested every night, and troubleshooting.

---

## Build from source (developers)

You only need this to hack on OpenJammer itself — players use the links above.

```bash
bun install   # bun only — one toolchain, one lockfile
bun dev       # browser dev server (Vite), prints a localhost URL
bun native        # desktop app, hosts CLAP plugins (first run: bun run oj setup)
bun native --all  # hosts VST3 (+ AU on macOS) too; needs CMake, the first build takes minutes
```

For the browser, build the engine once with `bun run build:core-web`, start `bun dev` and open
the printed URL. It opens on a keyboard, a synth and a speaker, already wired: press `Z`.
Native setup and prerequisites: **[CONTRIBUTING.md](CONTRIBUTING.md)**.

> OpenJammer uses **`bun`** for every package operation — never `npm`, `yarn`, or `pnpm`
> (one toolchain, one lockfile). See **[CONTRIBUTING.md](CONTRIBUTING.md)**.

---

## How it works — the core

One **Rust** engine, in [`core/`](core/README.md), plays a patch: a text file of nodes and
wires. The desktop app runs it as a program of its own, and a page runs the same engine as
**WebAssembly** in an AudioWorklet. One shared **React + TypeScript** interface edits the
patch and shows what the engine says. Everything that makes sound is a *kind*, a small
folder: the built-in ones are written the way yours are.

**Stack:** Bun · React + TypeScript · Rust · Zustand · Tauri (desktop) · Vercel (static PWA).
How the parts fit is in **[docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)**.

---

## Documentation

Full guides, the node catalog, audio setup, and the architecture live at the
**[OpenJammer docs](https://ponderingbgi.github.io/openjammer/)**:

- **[Play in 60 seconds](https://ponderingbgi.github.io/openjammer/play/first-patch/)** — build your first instrument.
- **[Audio setup & USB interfaces](https://ponderingbgi.github.io/openjammer/play/audio-and-latency/)** — interface picks, latency tuning, troubleshooting.
- **[Sound & instruments](https://ponderingbgi.github.io/openjammer/play/sound-and-instruments/)** — procedural voices, samples, SoundFonts, CLAP/VST3.
- **[Troubleshooting with the AI](https://ponderingbgi.github.io/openjammer/play/troubleshooting-with-the-ai/)** — let Ctrl/Cmd+K read your logs and fix your setup.
- **[Architecture & real-time safety](https://ponderingbgi.github.io/openjammer/build/architecture/real-time-safety/)** — how the audio thread never blocks.
- **[Plugin hosting contract](docs/plugins-hosting.md)** — formats, containment, quarantine, and compatibility testing.

---

## Contributing

We welcome contributions — new nodes, instruments, effects, and themes. See
**[CONTRIBUTING.md](CONTRIBUTING.md)** for development setup, code guidelines, the PR
process (open PRs against `canari`), and testing requirements. The contributor covenant —
the two beliefs, the code values, and the playbook — is in **[AGENTS.md](AGENTS.md)**.

---

## License

OpenJammer is licensed under **AGPL-3.0-only WITH the OpenJammer Plugin Exception**
([LICENSE](LICENSE) + [LICENSE-EXCEPTION.md](LICENSE-EXCEPTION.md)):

- ✅ Free to use, modify, and distribute.
- ✅ Open source, community-driven.
- ✅ **Plugins may carry any license — including paid, proprietary ones** — via the Plugin Exception.
- ⚠️ If you run a modified version as a web service, you must share your source code (not your plugins).

See [LICENSING.md](LICENSING.md) for the plain-language explainer and [TRADEMARK.md](TRADEMARK.md) for
the brand policy.

---

<div align="center">

**Made with ❤️ for musicians who code and coders who make music**

[Report Bug](https://github.com/ponderingBGI/openjammer/issues) · [Request Feature](https://github.com/ponderingBGI/openjammer/issues) · [Discussions](https://github.com/ponderingBGI/openjammer/discussions)

</div>
