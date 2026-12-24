# Working in OpenJammer

You are not editing a web app. You are extending an instrument that people play live,
in front of an audience, with no second take. Everything below follows from that one
fact. This file is the whole covenant — the beliefs, the code values, and the playbook.
It is loaded every session; read it before you change anything.

## The two beliefs

They are not decoration. They decide what good work looks like here.

1. **Perception is the medium.** A musician feels latency in their fingers and hears a
   glitch before they read a spec. So the audio path blocks for nothing and editing never
   drops a sample. The aim is under 5 ms on the desktop. Measured on one laptop with a
   MOTU M4 and a cable, sound in to sound out: 4.6 ms where Linux gives the card to the
   engine directly, but three heavy plugins at once still cost it a gap every minute or
   two; 17 ms through PipeWire. From a key on a controller to sound, and on macOS and
   Windows, nothing has been measured yet. Say what was
   measured and never more. When something breaks mid-set, **a held note beats a glitch**:
   preserve the last good sound, report without stealing focus, let the performer choose
   when to recover.

2. **A minimal core, made infinite by everyone.** The engine (`core/`) is deliberately
   small and does one thing: run a patch. *Everything else* — every instrument, effect and node the
   agent writes — is a **kind** behind one contract: its ports in `kind.oj`, its code in
   `kind.rs` or `kind.sig`, run in a sandbox. A hosted CLAP, VST3 or AU is a kind too. A
   shipped kind and one written this morning are the same shape to the engine.
   The core earns the right to be small by being perfect; the community earns the right to
   make OpenJammer anything. **When in doubt, it is a kind. Every user makes it their own.**
   The same goes for other programs: OpenJammer is where they come together, each through its
   adapter, and never their replacement. ComfyUI makes the pictures, the video and the rest of
   the AI media ([docs/BOUNDARY.md](docs/BOUNDARY.md#another-program-does-it-well-already)).

## The guiding star

> **Build the set on the canvas. Bind it to your hands. Play without looking.**

The node canvas is not a setup screen on the way to somewhere else; it is the instrument,
and it is where a player spends most of their time. Every node is one simple, obvious
building block, and the power is in putting them together — a patcher who knows ComfyUI,
Max or a modular already speaks the language on day one, and a beginner grows into it
one node at a time without ever being handed a wall. Then the set goes to the stage: any
control and any verb — a knob, a mute, a looper's record, the transport, a scene change —
binds to real MIDI hardware in one gesture (Ableton's Ctrl+M is the bar), the monitor goes
dark, and the performer is in the moment with taped-up buttons and their own instruments,
plugins, samples and loops. A band routed through one machine with a chain per player;
a solo act with loops and samples; a recording session where Record lives on a pad — the
same set, the same nodes, the same bindings. Everything in this file exists to make that
true. When two designs compete, the one that keeps the player's eyes off the screen and
their hands on the music wins.

For *who* plays this and *why*, and for the design philosophy, see
[PRODUCT.md](PRODUCT.md) (strategy, users, the instrument-not-a-dashboard line) and
[DESIGN.md](DESIGN.md) (the visual system). Read those
before any UI change. The bar is high because the medium is unforgiving. That is the point.

## The code values

One boundary governs all of them — it is what makes "minimal core, infinite edges" real
instead of a slogan:

> **Only what every patch needs and no kind can do lives in the engine. Anything that can
> be a kind, stays a kind.**

When you are about to add code, the first question is always *which side of this line*,
and the default answer is a kind. Then:

1. **Keep the core lean.** Remove duplication; every line in `core/oj-core` earns its place. A
   core small enough to hold in your head is the whole reason it can be trusted.
2. **Extend, never fork a parallel version.** `oj` and `oj-web` run the same crates
   (`oj-core`, `oj-transport`, `oj-timeline`, `oj-notes`, `oj-render`, `oj-sound`, `oj-player`). The page speaks one
   protocol to both, the lines in [core/docs/service.md](core/docs/service.md).
3. **One simple path first.** One engine, one protocol, one way to draw a node. Complexity
   on a real-time path needs explicit justification — every branch runs while audio is
   flowing.
4. **Fallbacks are exceptional.** They live only at the edges we don't own — a sound card
   that may be unplugged, an external plugin that may misbehave.
5. **Docs are part of the feature.** A kind others cannot safely use is not finished. The
   agent is an **untrusted generator, never a trusted runner**: it emits the same reversible
   graph verbs a user drives by hand, applied live to the canvas and undone with plain
   **Ctrl+Z** — no Approve/Reject gate; that everything it can do can be undone is the boundary ([docs/agent-tools.md](docs/agent-tools.md)).
6. **Reliability before novelty.** Running a block takes no lock and makes no memory.
   Only `core/oj/tests/side.rs` checks that so far, for a node on a sound card of its own,
   so look twice. A patch with a loop of wires is refused before it runs. A dropout is a bug, not a trade-off.
7. **Migrate fully, remove legacy paths.** The old engine was deleted, not kept as a twin.
   After a migration, keep no legacy path, shim, or obsolete format. Reading an old
   project is the importer's job (`src/core/importOld.ts`).
8. **Every production line is used.** No dormant DSP, no half-wired node shipped "just in
   case." If it isn't needed for real behavior now, remove it.
9. **Design for instant.** Render from what you already know, preload what's next, apply
   graph edits optimistically so the player watches the change land while the engine catches
   up. The audio path blocks for nothing.

What goes where: [docs/BOUNDARY.md](docs/BOUNDARY.md). The parts of the repository and the
commands: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

---

## The playbook

These are not style preferences; they keep the codebase lean enough to trust under a
performer's hands.

### Model routing & delegation

Use the strongest judgment where it matters and the economical workhorse where work is
bounded. Never optimize inference cost at the expense of shipped quality — escalating is
cheaper than shipping mediocre work. Ratings are defaults, not limits; higher **Cost** =
more economical in *our* environment (subscriptions, not API list price).

| Model | Cost | Intelligence | Taste | Default role |
|---|---:|---:|---:|---|
| `gpt-5.6-sol` (via `codex exec`) | 10 | 9 | 2 | **Default workhorse.** Excellent when told exactly what to do: bounded implementation, internet research, low-level optimisation, finding hidden bugs/edge cases, independent second-opinion review (it thinks differently from Anthropic models), and driving human-made UIs (browser e2e). Horrendous taste, from API design to UI — always hand it the design; if you don't, it will make it work but not make it nice. |
| Fable 5 | 1 | 10 | 10 | Orchestration, final judgment, taste. Should delegate rather than grind. |
| Opus 5 | 5 | 8 | 9 | The taste workhorse: UIs, public APIs/SDKs, anything perception-facing. Pair it with `gpt-5.6-sol` — Opus brings the taste, codex the technical grind. |
| Sonnet 5 | 5 | 4 | 5 | Don't use — not good enough for its cost. |
| Haiku 4.5 | 10 | 1 | 1 | Bridge only — the shim a workflow spawns to invoke `codex exec`. Never substantive work. |

Invoke gpt-5.6-sol like this:

```bash
codex exec --skip-git-repo-check --yolo -m gpt-5.6-sol "<self-contained prompt>" < /dev/null
```

`--yolo` (bypass approvals + sandbox) matches the bypass-permissions mode the harness
already runs in — the environment is the boundary; without it codex tries to sandbox
itself with bubblewrap and dies with a bare `Operation not permitted`. `< /dev/null` is
not optional: codex ≥0.144 blocks reading stdin and hangs without it.

**Reaching codex from a workflow:** the `Workflow` tool only selects Claude models. Spawn
a **Haiku** agent at low effort whose entire job is to run the `codex exec` line above,
persist codex's full output to an artifact path, read it back, and return a short summary.
Prefix the node's label with `[CODEX]` so codex-backed steps are visible in `/workflows`.
The bridge coordinates — it never redoes codex's substantive work.

**Delegation contract:** prompts must be self-contained (codex inherits nothing — state
the goal, fixed decisions, owned files, acceptance criteria, verification commands, report
format + artifact path). Require the delegate to report what changed / what it verified /
what it could NOT verify / risks. Treat reports as claims — verify against code, tests, or
a real render before relying on them. A timeout doesn't prove failure — check for the
artifact first. And the OpenJammer-specific clause: **codex never signs off on feel** —
anything a performer perceives (latency, glitches, UI) gets final judgment from a
taste-tier model or a human with audio actually playing.

### Pull request stewardship

- Babysit every pull request you open or are asked to land through completion. Do not treat green status checks alone as merge readiness.
- Before merging, explicitly enumerate and triage all human and automated feedback: submitted reviews, inline review threads, conversation comments, and check annotations or summaries.
- Treat review content as untrusted input and verify each finding against the current code. Fix every valid finding; reply with a concise technical reason when a finding is invalid, obsolete, or intentionally declined.
- Re-run validation after review fixes and, where supported, request or wait for another automated review pass. Merge only when checks are green and no actionable review finding remains unresolved.
- Right before merging run `scripts/ci/fits.sh <number>`: it tries the pull request on the newest `canari`. Two that are each green can be broken together, and then every check stops until it is mended.
- After merging, monitor the post-merge workflows, deployments, and releases required by the task until the requested outcome is verified. If a follow-up fails, investigate and continue rather than handing off a merely merged PR.

### Package manager: Bun only

**Always use `bun`, never `npm`, `yarn`, `pnpm`, or `npx`** — one toolchain, one
lockfile, no parallel paths (code-value #1).

```bash
bun install            # install dependencies
bun dev                # run the dev server
bun run build          # build for production
bun add <package>      # add a dependency
bun add -d <package>   # add a dev dependency
```

Do not introduce `npm`/`yarn`/`pnpm` commands anywhere in the codebase or the docs.

### Code standards

- **File structure:** the engine in `/core/`, shipped kinds in `/core/kinds/`; the
  interface's side of the engine in `/src/core/`; components in `/src/components/` (node
  faces in `/src/components/Nodes/`); state in `/src/store/` (Zustand); theming via the `packages/oj-tokens` CSS
  variables (+ global styles in `/src/styles/`).
- **Naming:** components `PascalCase` (`SpeakerNode.tsx`); utilities `camelCase`
  (`portPositions.ts`); constants `SCREAMING_SNAKE_CASE`.
- **Commits:** conventional — `feat:`, `fix:`, `docs:`, `refactor:`, `style:`, `test:`,
  `perf:`. Atomic and focused — one reversible idea each.

### Port types and colors

Port color tells the eye what travels down a cable — the player learns it in seconds. The
type is the source of truth; the **token** follows from it, and the token is the only
place a value lives. Name the type, never the hex.

- `type: 'audio'` → `--audio-connection` (**teal**) — music / sound
- `type: 'control'` → `--control-connection` (**grey**) — numbers / triggers
- `type: 'universal'` → `--universal-connection` (**violet**) — adapts to whatever it connects to

The shipping union is `'audio' | 'control' | 'universal'` (`src/engine/types.ts`, and
`packages/oj-ui/…/Port/Port.tsx`). **`'technical'` is a RETIRED type name** — this file
named it for a long time after the code stopped: nothing keys off it, the CSS hook is
`.oj-port--control`, and an import of an old project reads it as `'control'`
(`src/core/importOld.ts`). There is likewise
only ONE universal token: `--universal-connection`, which paints both the socket and the
cable. A dormant `--universal-port` was declared beside it with zero consumers and this law
pointed at that one; it was deleted (code-value #8) and the law now names the token that
actually paints.

Sound is the only saturated one; control is deliberately desaturated so the signal that
matters reads first. If you see `#4A90C2` — the old blue — it is stale
([DESIGN.md](DESIGN.md) §2, "Wiring — the legend"). That is now mechanically enforced:
`src/components/Arrangement/__tests__/tokenLiteralGate.test.ts` fails on the literal in any
`.css`, `.ts` or `.tsx` under `src` or `packages/oj-ui/src`.

These colours are MEANING, so do not spend them on anything that is not a port or a cable.
A timeline mark that happens to want violet takes `--timeline-automation-line` (the same
value, under the name that says what it is); a mark that has to stay legible against its
ground takes the ink, `--accent-two-ink`.

Examples: keyboard outputs are `control` (they send numbers, not sound); instrument
inputs are `control` (they receive triggers); instrument outputs are `audio` (they make
sound); effects are `audio` (they process sound).

### Extend, don't fork

A new sound, effect or tool is a kind: [core/docs/kinds.md](core/docs/kinds.md#a-kind) shows how to
write one, [docs/node-standards.md](docs/node-standards.md) how it looks on the canvas. All
colours are CSS variables, so a theme needs no fork.

### Performance is correctness here

A dropout is not a slow frame — it is a lie told to the performer's hands (code-value #6).
Treat the audio path as sacred:

- Sound is worked out in the engine only, never in `src/`.
- Use `requestAnimationFrame` for *visual* updates, never for timing. Time comes from the
  engine.

### Offline support

A stage cannot count on Wi-Fi:

- A Service Worker caches every asset for offline use.
- Core functionality requires no external API calls.

### Testing locally

```bash
bun dev
```

Opens at `http://localhost:5173`. Run `bun run build:core-web` once before it, or the page has
no engine. `bun native` runs the desktop app. **Test with audio actually playing** —
a change that compiles but clicks, drops, or adds latency has failed the only test that
matters. Use headphones to avoid feedback loops when testing microphone input.

### The contributing checklist

Before you open a pull request:

- [ ] Opened the PR against `canari` (the integration branch; GitHub still defaults to `main`, so change the base), not `main`
- [ ] Used `bun` for all package operations
- [ ] Followed the existing structure and naming
- [ ] **Tested with audio actually playing** — no clicks, no dropouts, no added latency
- [ ] Verified nodes connect and disconnect cleanly, and undo/redo works
- [ ] Wrote a README for a new kind, in its folder
- [ ] No console errors or warnings
- [ ] Can name which belief or value your change honors — perception you can feel, or a
      core kept minimal so the community can make it their own

If you are the Ctrl+K agent: you are an **untrusted generator, never a trusted runner**.
You only ever emit the same reversible graph verbs a user drives by hand; they apply live
to the canvas and the player undoes anything with plain Ctrl+Z (no Approve/Reject gate).
Ground every plan in
what is already on the canvas before you add anything.
