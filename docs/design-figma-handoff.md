# OpenJammer × Figma — handoff & 3-way sync

How code, **claude.ai/design**, and **Figma** stay in sync, and exactly what the designer
does on day one. Written for the kickoff next week.

## First: "FigJam" vs a Figma design file

**FigJam is a whiteboard** (sticky notes, diagrams, brainstorming) — components, variables,
and a library **cannot** live there. A component library lives in a **Figma _design_ file**
published as a **Team Library**.

So when the designer said "create a Figma jam," it's one of two things — **confirm which**:
- A **planning/kickoff jam** = a working session, optionally on a FigJam board. Fine to have one
  for planning; just not where the components live. (Say the word and I'll create a FigJam board too.)
- They meant a **design file**. That already exists: **OpenJammer oj-ui Library** →
  https://www.figma.com/design/ayHEMsJL1BPhvTYWi1CFJs — this is where the library is being built.

## The 3-way sync model (it's not a triangle of equals)

There is **one source of truth per concern**, fanned out to the three surfaces:

### Tokens → one source: the repo's DTCG files (`packages/oj-tokens/tokens/`)

**What is in there today (New DNA, counted from the files):** **37 primitive** tokens
(`primitive.json`) + **53 semantic** tokens per theme, in **exactly two theme modes —
Light (default) and Dark**. The three sketchbook themes (`cream` / `cyberpunk` /
`midnight`) are retired; there is no third mode to bind. Both themes declare the *same*
53 keys — key-set parity and a no-digits-in-key-names rule are both asserted by a test —
so a mode switch is a pure value swap. That is **143 token entries / 90 distinct CSS
custom properties** in play.
- **→ code**: Style Dictionary (`bun run tokens`) → `dist/variables.css` + `themes.ts`.
- **→ claude.ai/design**: the design-sync (a static Light snapshot ships in the bundle).
- **→ Figma**: **Tokens Studio** plugin Git-syncs those exact DTCG files → **Figma Variables**.
  On the **free** tier this leg is **one-way (pull-only)**: Tokens Studio's multi-file *folder*
  sync — which is what our `tokens/` directory uses (`$metadata.json` / `$themes.json`) — supports
  **pull**, not push. A designer **Pulls** the latest tokens, switches the Theme mode, and
  **Applies** them; they **cannot push token edits back from Figma**. Tokens are authored in the
  repo as PRs (a true Figma → repo write-back would need **Tokens Studio Pro** *and* tokens to be
  authored in Figma — neither is our path today).
- *(Already seeded:* I built the Figma Variables directly — 2 collections, 2 theme
  modes. Tokens Studio then keeps them in step by pulling from the repo going forward.)*

### Components → one source: the code (`packages/oj-ui`)
- **→ claude.ai/design**: **60 exported React components** (48 named components + 12 icons,
  from 44 component folders in `packages/oj-ui/src/index.ts`) — synced, live + browsable.
  Ladle stories cover most of them; the rest are covered by the claude.ai/design previews.
- **→ Figma**: the **designer builds the Figma components** (the visual masters), using the
  claude.ai/design previews + the variables as reference. There is **no reliable automatic
  code→Figma component generation** — Figma components are design artifacts. (A plugin like
  *html.to.design* can paste a rendered card in as editable layers for a fast first draft, but
  it produces layers, not true variant components.)
- **→ link back**: **Code Connect** maps each Figma component to its `oj-ui` code component, so
  Figma Dev Mode shows the real code + feeds AI agents the right snippet. Components flow
  design→Figma (authoring) + a code link back; they do **not** sync visually both ways.

**In one line:** tokens are authored in the repo and **mirror one-way into Figma** (Tokens Studio
Pull); components are authored in Figma by the designer against the code + claude.ai/design, then
linked to code via Code Connect.

## Plan & seat — what we have, what's gated

The OpenJammer file currently runs on **Education = Professional**, with a **Dev seat** (not a
View seat). On that tier **Dev Mode, library publishing, and up to 10 variable modes all work** —
verified: the file and the 2 theme modes were created fine. The **only**
things OpenJammer wants that Professional does *not* grant are **Code Connect** (Dev-Mode code
snippets), **native branching**, and the **REST Variables write API** — all Organization/Enterprise.

Education is a **personal** student/educator grant (SheerID, re-verified annually); it is **not**
available to an open-source project as an entity. The system is built to **degrade, not break**:
if the grant lapses the file drops to **Starter**, the two Theme modes become **read-only** (the
data is safe, editing is frozen), and the code-first token path keeps working untouched — it never
depended on Figma writing anything. A durable **paid Professional Dev seat (~$12/mo, re-check
[figma.com/pricing](https://www.figma.com/pricing/))** restores the same capabilities permanently
if you want insurance against a lapse.

| Capability | Starter (Free) | Professional | Organization | Enterprise |
| --- | --- | --- | --- | --- |
| Publish team libraries | No | Yes | Yes | Yes |
| Dev Mode (inspect) | No | Yes (Full/Dev seat) | Yes | Yes |
| Code Connect (code snippets in Dev Mode) | No | No | Yes | Yes |
| Branching & merging | No | No | Yes | Yes |
| Variable modes per collection | 1 (effectively none) | up to 10 | up to 20 | unlimited |
| REST Variables API (write, headless CI) | No | No | No | Yes |
| Version history | 30 days | unlimited | unlimited | unlimited |

*(Pricing, USD/annual, checked 2026-06-20: Pro Full $16 / Dev $12 / Collab $3; Org Full $55 /
Dev $25; Ent Full $90 / Dev $35; View seats free. Pricing changes periodically — re-check
[figma.com/pricing](https://www.figma.com/pricing/).)*

## Day-one checklist for the designer

1. **Tokens → Figma Variables (Tokens Studio, pull-only on free).** Install the *Tokens Studio for
   Figma* plugin → Settings → Sync providers → **GitHub** → PAT (Code **read** access is enough on
   the free path) → **folder** path `packages/oj-tokens/tokens`, branch `canari`, **token format:
   W3C DTCG**. Pull. The repo already has `$metadata.json` + `$themes.json` defining the sets/themes,
   so the plugin creates: a **Primitives** collection + a **Theme** collection with **Light / Dark**
   modes. *(The variables + 2 modes already exist in the file — Pull just
   to confirm the mapping matches; reconcile rather than duplicate. "Export to Figma Variables" is a
   Tokens Studio **Pro** action and isn't needed on the free path.)* Remember the folder sync is
   **read-only on free** — Pull and Apply themes here; you don't push token edits back (those are
   repo PRs).
2. **Components → Figma.** For each component: build the master with auto-layout, **bind every
   visual property to the variables** (fills → `color/*`, padding/gap → `space/*`, radius →
   `radius/*`, type → `text/*` + `font/*`, borders → the semantic `color/border-*` variables),
   and create its variant set. Use the **live previews at the claude.ai/design project** as the
   visual spec, and each component's `.d.ts` (in the repo / synced) as the prop contract.
3. **Find the code (no Code Connect on free).** Code Connect (live code snippets in Dev Mode) needs
   an **Org/Enterprise** plan, so it stays dormant — the 53 `.figma.tsx` mappings are already
   committed and publish automatically the moment a sponsored plan adds `FIGMA_ACCESS_TOKEN`. On the
   free path the bridge is instead: the generated **"Find the code"** docs index (component ↔ code ↔
   Ladle ↔ Figma ↔ Claude Design), and the in-house **"stamp code links"** Figma plugin
   (`packages/oj-figma-plugin/`) — run it once to write each component's import line + source/live
   links into its Figma description, visible in the Assets panel **without Dev Mode**.

## Component inventory (60 — the build list)

Primitives: Button (variant: node/primary/secondary/success/danger/ghost/link · iconOnly · active),
IconButton, Input, Textarea, Select, Field, Slider, Toggle, **Knob**, ProgressBar, Spinner,
StatusPill, Chip, Kbd, Callout, Banner, Surface, Swatch, Marquee, OffscreenPointer,
SegmentedControl, Tabs, List, ListRow, CodeBlock, ValueScrubber, ParamRow, + 12 Icons
(Apple/Bolt/Check/ChevronDown/ChevronRight/Close/Download/Linux/Mute/Speaker/Warning/Windows).

Composites: Port (kind audio/control/universal · direction · connected · active · placeholder),
PortRow, NodeShell, NodeFrame, KeyTile, Cable, **Meter**, **TransportPill**, TimeRuler,
LaneButton, Waveform, WaveformView, WaveformCanvas, DeviceSelect, Modal, PanelHeader,
EditableLabel, Menu (+ MenuItem/MenuCategory/MenuSeparator).

Three components are new with the New DNA and have **no Figma master yet**: **Knob**
(52px dial, accent tick sweeping −135°…+135°), **Meter** (six bars driven per-frame by
`--oj-meter-signal`), **TransportPill** (the one floating transport). Build those first —
they are the most visible new objects in the product.

Two things about the **Port** master changed and are load-bearing:

- Ports are now **recessed socket wells living inside the node body** as labelled rows —
  inputs left, outputs right, first row of the body. They no longer float on the card edge.
  **Ports never glow.**
- Port-colour meaning is still the legend a player learns in seconds, but audio is now
  **teal** (`color/audio-connection`), not the old blue: **audio = teal, control = grey,
  universal = violet**.

## Current status (what's built vs the designer's part)

- ⏳ Figma file created + Variables (Primitives + Theme modes), scoped + `var()` code syntax —
  **but seeded from the retired sketchbook tokens.** The New DNA changed every semantic value,
  removed the third theme mode, and added the `*-ink` / `border-control` / four-shadow /
  `focus-ring` / `overlay-scrim` roles. **Day-one action: Pull in Tokens Studio and reconcile
  to 37 primitives + 53 semantic × 2 modes, then delete the orphaned third mode.**
- ✅ Tokens Studio sync files committed (`$metadata.json`, `$themes.json`) — token leg ready.
- ✅ claude.ai/design has the component set (the visual spec) — **60 exported React components**
  as of the New DNA.
- ⏳ **53 Figma component masters built** against the *sketchbook* look — across pages Primitives / Composites / Icons,
  every fill, padding, radius, stroke, and font-size **bound to the Variables above** (so a
  Theme-mode switch in Figma restyles them, exactly like the app). Build scripts are committed
  under `.design-sync/figma-scripts/` (re-runnable). Because every property is variable-bound,
  re-pulling the New DNA tokens re-skins them for free — but **construction** changed in ways a
  value swap cannot express, and those masters need rebuilding: flat inset Buttons (no border,
  no shadow), socket-well Ports inside the node body, Chips with **no dot glyph**,
  Callout/Banner with **no left accent bar**, and hairline (never 2px) borders throughout.
  Also still open from the first build: a few tall variant-sets overlap their neighbours
  (fixed-grid placement — just drag apart), and `IconLinux` / `IconWindows` have approximated
  glyph paths to redraw.
- ✅ **Code Connect mappings written + automated** — **53 mappings across 37 committed
  `.figma.tsx` files** (`packages/oj-ui/src/components/**`; multi-export files like Menu/Icons hold
  several), parse-validated, snippets → `@openjammer/oj-ui`. PRs validate them; merges to `canari`
  publish via `code-connect.yml`.
  ⚠️ **7 of the 44 component folders have no `.figma.tsx` yet**: `Knob`, `Meter`, `TransportPill`,
  `ParamRow`, `LaneButton`, `TimeRuler`, `WaveformCanvas`. They need a mapping when their Figma
  masters exist.
  ⏳ Three one-time human steps before snippets show in Dev Mode, all at the **Organization/
  Enterprise** rung: **publish the oj-ui library** in Figma, an **Org/Enterprise plan** (Code
  Connect isn't on Starter/Professional/Education), and the **`FIGMA_ACCESS_TOKEN`** repo secret.
  Until then the publish step skips cleanly.
- ✅ **`bun run tokens` is no longer a thing humans run** — `tokens.yml` auto-rebuilds + commits
  token artifacts on any token PR.
