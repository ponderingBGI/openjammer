# UI text audit: show, don't tell

The rule, in the owner's words: way less text everywhere, explanations in one
hover system (explain mode, like Ableton Live, unified with the hover hints),
short and intuitive, so you know in a split second what is going on.

What that means in practice:

- A panel, menu or card carries almost no prose. A control says what it is with
  one or two words, an icon, or its own state.
- Explanations live in **one** place: `src/hints.ts`, shown through oj-ui's
  `Hint`. A short hint (a few words and the shortcut) shows on hover or keyboard
  focus; in explain mode the fuller words (at most two short sentences) show in
  the "?" panel.
- A warning the person must read **before acting** stays on screen, in the
  fewest words that are still true. Errors say what happened and what to do, in
  one line.
- State is a tinted pill (`StatusPill`) or the control itself, never a small
  filled circle.

## How others do it

Written from what I know of these products; I could not open them from this
environment, so details marked *(unverified)* are worth a look before they are
quoted as fact.

| Product | What it does | What we take | What we leave |
|---|---|---|---|
| **Ableton Live, Info View** | A fixed panel in the bottom-left corner describes whatever is under the pointer: a bold title and a few lines. Toggled with `?` (or from the View menu). No popups move around the set. | One fixed place for the fuller words, toggled with `?`. Newcomers read in one spot; nothing jumps over the patch. Point at anything, read it there. | It is on by default and takes permanent room; some entries run to a paragraph. Ours stays two sentences and is off for anyone who said they know this. |
| **Bitwig Studio, interactive help** | A help mode that overlays the interface with labels and arrows pointing at areas, linked to the manual *(unverified: exact trigger and coverage)*. | The idea that help is a **mode** you enter and leave, not text that is always there. | Overlays covering the work surface: on a live instrument nothing should cover the patch. |
| **Logic Pro, Quick Help** | A Quick Help button in the control bar; the description of the item under the pointer shows in a floating window or at the top of the inspector. Separate short "help tags" (tooltips) still exist beside it. | Same as Ableton: one toggle, one place, the item under the pointer. | Two separate systems (help tags and Quick Help) with different words for the same control. Ours feed both levels from one entry. |
| **Figma, tooltips** | A small dark tooltip with the name and the shortcut as a keycap, after a short delay; once one is open, moving along the toolbar shows the next one at once. | Exactly this for the short level: a few words and the keys, ~500 ms delay, instant while moving between controls. | Nothing. |
| **Figma, share dialog** | One field to invite by email, people as rows with avatar and role menu, a "Copy link" button, and one line saying who the link lets in ("Anyone with the link can view") as a menu *(unverified: current wording)*. | The single line that says what the link grants, kept visible. Copy as a button, not a sentence. | Role menus: Openjammer has one role today (edit). |
| **Linear, share/copy popovers** | Copy-link actions confirm in place or with a tiny toast; very few words *(unverified: exact surface)*. | Copy that confirms on the control itself. | — |
| **Notion, share popover** | An invite field, people with role menus, a "General access" row with an icon and one short line, and "Copy link" at the bottom that turns into "Copied". | Copy turns into its own confirmation; access as one short line with no paragraph. | The tabbed Share / Publish split: we have one thing to share. |
| **Google Docs, share dialog** | One field "Add people and groups", people as chips/rows with avatar and a small role menu, "General access" with an icon and one line ("Anyone with the link"), a Copy link button *(unverified: whether it confirms in place or with a snackbar)*. | People as compact chips, one link field, one line of access. | The modal: ours is a small popover from the top bar, which a performer can dismiss with Escape. |
| **Apple HIG, help tags and progressive disclosure** | Help tags (tooltips) are a short phrase describing what a control does, do not repeat the control's label, and are not the only place essential information lives. Progressive disclosure: show what most people need, reveal the rest on demand. | Short hints, never the only place a warning lives; the explain level is the "on demand". A hint that only repeats a control's name is not read twice to a screen reader. | — |

### The form for Openjammer (why)

1. **A fixed explain panel, like Ableton's Info View**, opened with `?`: one place, nothing jumps around the patch, a newcomer reads in one spot.
2. **Short hover hints for everyone else, like Figma's**: a few words and the shortcut, ~500 ms delay, instant while moving along a toolbar.
3. **Both are fed by the same entry** (`src/hints.ts`), so the bubble and the panel can never disagree, and while explain mode is open the bubbles step aside.
4. **The words are the control's accessible description**, so keyboard and screen-reader users get them on focus; Escape hides the bubble; nothing essential is hover-only.
5. **Warnings stay on the surface** in one short line (who can use a link, what a guest can touch, that letting a kind through runs code); only explanation moves into hints.

## What existed, and what there is now

There was **no hover explain mode** in the app on `canari`. I searched the React
app, `packages/oj-ui`, the plain-JS canvas (`core/canvas/`), every local branch
and every pull request on GitHub for explain, info view, help mode, hint,
tooltip, `aria-describedby` and `data-help`. What there was:

1. **The "?" panel** (`src/components/Toolbar/HelpPanel.tsx`): the round "?" at
   the bottom right of the canvas, opened with `?`, a static list of twelve
   shortcuts and the current keyboard mode. It explained nothing on hover. One
   call site (App), its words hard-coded in the file.
2. **The browser's own `title` tooltip**: 309 `title=` attributes in 91 files of
   `src` and `packages/oj-ui` (about 180 of them real tooltips; the rest are
   headings of `Callout`, `PanelHeader`, `GuideStep` (since removed), `NodeShell`). Words written
   inline at each call site, shown after the browser's own delay, never on
   keyboard focus, read by screen readers inconsistently.
3. Smaller ones: 5 `aria-describedby`, the `Toggle` `description` line, the
   first-run `HintBubble` (a one-off banner, not a hover system).

Now there is **one**:

- `packages/oj-ui/src/components/Hint/`: `Hint` (wraps one control), `HintLayer`
  (the one bubble, mounted once in `App`), and `hintStore` (explain mode and the
  control under the pointer). No new dependency.
- `Button`, `IconButton`, `Chip`, `StatusPill` and `Toggle` take a `hint`, and
  take a plain `title` as the short hint, so none of them renders a native
  tooltip any more. An icon button hints its label (and `keys`) by default.
- `src/hints.ts` holds the words of the top bar, explain mode and the share menu.
- The "?" panel **is** explain mode: title and keys of what is pointed at, its
  explanation in a fixed three-line area, the shortcuts below. Opening it turns
  bubbles off; closing it turns them back on.

Native `title` left: 54 on raw elements in 27 files of `src` (mostly `span` and
`button` inside node faces), 11 in five oj-ui components (`TransportPill` 7,
`Knob`, `Port`, `ParamRow`, `EditableLabel`), and 22 in `core/canvas/index.html`.
See judgement call 1.

## The share menu

Words visible in the panel (measured in the rendered page, form fields not
counted), light and dark identical. Screenshots in `/home/user/wt/lesstext-shots/`
(`share-*--{light,dark}--{before,after}.png`).

| State | Before | After |
|---|---:|---:|
| Alone on the engine | 155 | 43 |
| Two people here | 151 | 44 |
| Link copied | 150 | 44 |
| Invitation out (another computer) | 137 | 54 |
| Joining | 134 | 45 |
| Answer to send back | 142 | 46 |
| Linked | 147 | 25 |
| An edit held back | 187 | 46 |
| Link lost | 177 | 51 |
| Trigger | "Collaborate" | "Share", or "3 here" in a pill |

What changed: the "On this engine" heading and "Your name" field became a row of
name pills, yours being the name field itself; the link field's caption is "This
computer" and its Copy turns into a check and "Copied" in place; the two-sentence
link note is one warning line ("Anyone with this link can edit this patch.");
"Across computers" is "Another computer" with its state in the pill and steps of
two words; the 56-word paragraph about what travels became one warning line shown
only before linking ("They can only edit this patch: not your engine, sound
devices or files. They and Google's STUN server see your IP address."), with the
server's name and what is saved here in its hover; the toggle's 18-word
description moved into its hint; errors keep what happened and what to do in one
line.

## Audit

Words are counted in the source of each surface, every state together (text
nodes and string props a person sees). They are rough: they include states a
person rarely sees, and they miss text built in code. Per-item counts in the
second table are exact.

| # | Surface | Words today (source) | After | What I did / propose |
|---|---|---:|---:|---|
| 1 | Top bar | 79 | 45 | Done: undo/redo/settings/theme/project/2nd tab/offline hover words moved to `src/hints.ts`; "Collaborate" is "Share". Kept: "Offline — everything still works" the first time (state, said once). |
| 2 | Share menu | 226 | 128 | Done, see above. |
| 3 | "?" panel / explain mode | 12 | 5 | Done: it is explain mode now; warning shortened to "Nothing on 3: add a Keyboard node, or press 1." |
| 4 | First run (HintBubble) | 18 | 9 | Done (table below). Onboarding cards: not changed, judgement call 6. |
| 5 | Settings tabs | 490 | 465 | Done: Density, Redo setup, About tagline, diagnostics line. Rest: judgement call 3. |
| 6 | Node cards | 837 | 739 | Done: nine helper lines and error lines (table below). Rest: judgement call 4. |
| 7 | Arrangement | 144 | 140 | Done: empty state. Proposed: "P" for punch, judgement call 7. |
| 8 | Export dialog | 191 | 175 | Done: browser note, cancel note. Proposed: the streaming-advice line, judgement call 5. |
| 9 | Plugin browser | 122 | 117 | Done: quarantine line. |
| 10 | Library | 82 | 72 | Done: missing-files and empty-state lines. |
| 11 | Command bar / AI | 394 | 381 | Done: provider line. Kept: the free-period data warning (privacy). Judgement call 2. |
| 12 | Low-latency guide | 416 | 416 | Not changed: judgement call 8. |
| 13 | Safe mode, error screens | 103 | 95 | Done: keys panel error. Safe mode: judgement call 9. |
| 14 | MIDI device browser | 63 | 52 | Done: empty search line. |
| 15 | Dialogs (relink, import report) | 63 | 63 | Read; already short, errors already one line. Kept. |

Cuts made (exact words, before → after):

| File (`src/components/`) | Before | After | Text |
|---|---:|---:|---|
| `Shell/HintBubble.tsx` | 18 | 9 | "Press a key — nothing here can break. Drag a node, turn a knob; Ctrl+Z takes anything back." → "Press a key. Nothing can break: Ctrl+Z undoes anything." |
| `Settings/SettingsPanel.tsx` | 20 | 8 | "Nothing is ever taken away — this only decides what is in the way when you open a fresh canvas." → "What a fresh canvas shows. Nothing is removed." |
| `Settings/SettingsPanel.tsx` | 25 | 13 | "Run the three setup questions again. Your current patch is left exactly as it is; the new rig lands beside it and Ctrl+Z removes it." → "Ask the three questions again. Your patch stays; Ctrl+Z removes the new rig." |
| `Settings/AboutPanel.tsx` | 20 | 8 | "A node-driven instrument for live performance — you patch it while it is sounding, and it never stops to think." → "A node instrument you patch while it plays." |
| `Settings/AboutPanel.tsx` | 22 | 9 | "Opens a local diagnostics bundle you can copy to the clipboard, or reveal as an on-device log file. Nothing is ever uploaded." → "Copy or save a local log. Nothing is uploaded." |
| `Settings/KeybindingsErrorBoundary.tsx` | 17 | 9 | "An error occurred while rendering the keybindings panel. This may have been caused by invalid keybinding data." → "The keys panel failed, likely from bad key data." |
| `Arrangement/ArrangementSurface.tsx` | 14 | 10 | "Start a sketch, or ask the agent to dream one up. Ctrl+Z undoes anything." → "Start a sketch or ask the agent. Ctrl+Z undoes anything." |
| `Export/ExportDialog.tsx` | 18 | 11 | "Steps the wasm engine faster than real time and writes 24-bit WAV. FLAC and 16-bit dither are desktop-only." → "24-bit WAV, faster than real time. FLAC and 16-bit: desktop app." |
| `Export/ExportDialog.tsx` | 18 | 9 | "This renderer has no safe cancellation seam yet, so the dialog stays put until the file is finished." → "Can’t be cancelled: open until the file is done." |
| `Nodes/LibraryNode.tsx` | 35 | 11 | "The struck-through rows below point at files that are no longer where the folder scan left them. Nothing is lost — point OpenJammer at them again and every tag, crop and name comes with them." → "Struck-through files moved. Relink them: tags, crops and names come back." |
| `Nodes/LibraryNode.tsx` | 24 | 14 | "Point OpenJammer at a folder and every sound in it becomes searchable, taggable, and draggable straight onto the canvas. Nothing is copied or moved." → "Add a folder: its sounds become searchable and draggable. Nothing is copied or moved." |
| `Library/CoreLibraryPanel.tsx` | 18 | 8 | "Their rows are struck through. Point OpenJammer at the files and every input that plays them plays again." → "Struck-through rows. Relink them and they play again." |
| `Nodes/MIDINode.tsx`, `Nodes/MiniLab3Node.tsx` | 23 each | 15 each | "Web MIDI is unavailable in this browser. The cables stay wired — open OpenJammer in Chrome, Edge or Firefox to play the hardware." → "No Web MIDI in this browser. Open in Chrome, Edge or Firefox to play it." |
| `Nodes/CorePluginFace.tsx` | 17 | 13 | "The node keeps its values, wires and state. Install the plugin and scan again in the Browser." → "Values and wires are kept. Install it, then scan again in the Browser." |
| `Nodes/LooperNode.tsx` | 15 | 7 | "Record a pass, or drop an audio clip on this card to start a layer." → "Record, or drop an audio clip here." |
| `Nodes/SamplerNode.tsx` | 28 | 13 | "Its audio could not be found on this machine, so this slot makes no sound. Drop the file again — the shape above is the one that broke." → "Audio missing on this computer: the slot is silent. Drop the file again." |
| `Nodes/SamplerVisualNode.tsx` | 19 | 9 | "Wire a keyboard row in and its keys appear here as pads you can patch one at a time." → "Wire in a keyboard row: its keys become pads." |
| `Nodes/MicrophoneNode.tsx` | 16 | 11 | "The browser hides device names until you allow microphone access once. The default input still works." → "Names show once you allow the microphone. The default input works." |
| `Nodes/SpeakerNode.tsx` | 14 | 8 | "This browser cannot choose an output device. Sound is going to the system default." → "This browser plays to the system default only." |
| `Plugins/PluginsPanel.tsx` | 17 | 12 | "They crashed while being read, so we stopped asking and finished without them. Nothing else was affected." → "They crashed while being read and were skipped. Nothing else was affected." |
| `MIDI/MIDIDeviceBrowser.tsx` | 21 | 10 | "Try fewer letters. Any controller still works as a Generic Device — a preset only adds the labels and the picture." → "Try fewer letters. Any controller works as a Generic Device." |
| `CommandBar/AuthChooser.tsx` | 22 | 9 | "Choose who pays for the AI agent. This only sets the provider — every edit is still an undoable OpenJammer canvas action." → "Who pays for the agent. Every edit stays undoable." |
| `Shell/AppMenuBar.tsx` | 41 | 22 | "This browser cannot open a folder on your computer (that needs Chrome or Edge). Your work is still kept in this browser and comes back when you reopen — and File ▸ Export Workflow… writes a file you own right now." → "This browser can’t open folders (use Chrome or Edge). Your work stays in this browser; File ▸ Export Workflow… saves a copy." |

24 lines, 505 words before, 263 after.

## Judgement calls for the owner

Numbered, each with my recommendation.

1. **The native tooltips that are left** (54 on raw elements in node faces, 7 in
   the transport pill, 22 in the plain-JS canvas). *Recommend:* move them into
   `src/hints.ts` surface by surface, transport pill first (it is the most used).
   The transport pill's titles are what the Playwright journeys click by
   (`getByTitle('Record')`, `'Play'`, `'Stop'`), so that change comes with its e2e
   locators. The plain-JS canvas has no React; give it the same bubble look in
   CSS or leave it native.
2. **The AI panel's 34-word privacy note** ("The agent runs locally in the
   OpenJammer desktop app, which drives Pi with your own provider key…").
   *Recommend:* keep it visible (it is about what leaves the machine) but cut to
   "Runs on this computer with your key. Your session stays here." Same for the
   provider's free-period data warning: keep, as it is.
3. **Settings row descriptions** (21 `oj-set-row__desc` lines).
   *Recommend:* move each into a hint on its row and leave the label alone,
   except the ones that warn (audio device restarts, reset all keys).
4. **Node card helper lines that are left** (MIDI learn prompts, looper
   confirmations, instrument faults). The faults are errors and stay; the
   confirmations ("These cannot go back into the loop — their takes stay in the
   Library trash.") warn before an irreversible act. *Recommend:* keep both kinds,
   and turn the remaining empty-state lines into a glyph plus two words.
5. **Export dialog advice** ("24-bit WAV or FLAC at 44.1/48 kHz is what
   streaming services want."). *Recommend:* move it into the hint of the format
   control; it is advice, not a warning.
6. **Onboarding cards** (three questions over the studio). Short already; they
   are the first thing a newcomer reads. *Recommend:* leave as they are.
7. **The punch button reads "P"**. One letter is not intuitive. *Recommend:*
   "Punch". (Not done: it changes the arrangement header's width.)
8. **The low-latency guide** (416 words over six steps). It is documentation,
   not interface. *Recommend:* move it to the docs site and keep, in the app, the
   one checklist step that detects the interface and the one that plays the beep.
9. **Safe mode** (69 words). It is shown after repeated crashes, so it must say
   what happened and what to do. *Recommend:* "Openjammer restarted several times,
   so it paused here. Your patch is safe behind this." plus its two buttons.
10. **Explain panel open by default for the "first time" persona** (as the "?"
    panel was). *Recommend:* keep: it is how a newcomer learns that pointing
    explains things.
11. **"Hold unpinned kinds"** in the share menu. "Kind" is Openjammer's word for a
    node type; a newcomer may not know it. *Recommend:* keep the word (it is the
    product's) and rely on its hint; or say "Hold unknown plugins" if you prefer
    plain words over the exact term.

## Step 2: what was done with the judgement calls

- **1, native tooltips:** done. The transport pill, 51 raw elements in `src`,
  `Port`, `Knob`, `ParamRow` and `EditableLabel` use `Hint`; the engine's own
  canvas (`core/canvas`) has the same behaviour in `hints.js`, with the same
  words. A served patch's page now carries no `title` attribute (measured: 19
  before, 0 after on the React page; 22 to 0 on the canvas page).
- **3, settings rows:** explanations are hints on the label (dotted
  underline), kept in the page for a screen reader; warnings stay on the row.
- **4, empty node cards:** a glyph and two words (`EmptyCue`); faults and
  confirmations untouched.
- **5, export advice:** the Format control's hint.
- **11, "Hold unpinned kinds":** the word stays; its hint says what it guards
  against in one sentence.
- Explain mode shows only the pointed control; the shortcuts fold into one row.
- The canvas keeps a 56px band under the floating transport pill on a fresh,
  reset or fitted view.
- **2, AI privacy note (owner's decision):** the browser tier's note reads
  "Runs on this computer with your key. Your session stays here." The longer
  words (Pi, your own provider key, the browser has no place to run it) are
  its hint and the download button's. The provider's free-period data warning
  stays as it is.
- **7, punch button (owner's decision):** the "P" is a punch-in icon (two
  range brackets with a take dropping between them, drawn in oj-ui's icon
  style). Its name is "Punch"; the word and its key `P` are in its hint;
  pressed is the button's accent fill. The header keeps its width.
- Left for the owner: 6, 8, 9, 10.

## Polish: say it once

Two patterns, fixed where found:

- **Settings header sentence** ("Theme and how much the instrument shows you by
  default.", one per tab): gone from view. Each tab name carries a short hint
  ("Theme and density", "Devices and latency" and so on) and the full sentence
  as its explain text.
- **Appearance > First run:** the row label "Redo setup" beside a "Redo setup"
  button. Now the section heading and the button; the explanation is the
  button's hint.
- **About > Diagnostics:** the label "Report a problem" beside "Report a
  problem…". Now the heading and the button; "Copy or save a local log.
  Nothing is uploaded." is its hint (the report dialog says the same up front).
- **About > OpenJammer:** a second version chip under the one in the dialog
  header. Removed; the licence chip stays.
- **Updates > Installers:** the label "Download installer" beside "Download
  Stable". Now the heading and the button, with the label as its hint.
- **Updates > Roll back:** the label "Roll back" beside "Roll back…". The label
  is gone; what it restores stays visible beside the button, because it is a
  warning.

Checked and kept: the other dialog subtitles say something their title does not
(the audio-health verdict, the waveform editor's gestures, the issue reporter's
privacy line, the low-latency guide, which is decision 8). Audio rows name a
thing ("Microphone") beside an action ("Capture mic"), which is not a repeat.

## After canari 9d66ecd (clips, mixer, automation, importer, cards, panels)

The same rules, applied to what PRs 219 to 227 and the panels branch added.
Behaviour is unchanged; only words and where explanations live moved.

- **Native tooltips:** `ListRow`, `WaveformView` and `ValueScrubber` in oj-ui
  now say a `title` through `Hint`, as `Button`, `Chip` and `StatusPill`
  already did. That covers every caller (library rows, recorder takes, audio
  health rows, sampler clips, root notes, looper length). Raw elements with a
  `title` became `Hint`s: clip gain and fade handles (the value is the hint,
  the gestures are the explain text), the master meter, the engine banner, the
  audio input route and its delay chip, sampler zone names, keymap keys and
  empty slot, the voice picker button, About's Kinds row.
- **Import report:** the summary is "3 nodes imported. Ctrl+Z undoes it." plus
  "Gaps below." when there are any (was up to 40 words). The song line is
  "Name: now the timeline, Tab opens it. 3 clips, 8 notes. 92 BPM in 3/4 on
  transport (new)." The note on inner parts and merged wires is two short
  clauses. Each dropped, lost or refused item keeps its visible reason.
- **Audio health:** the header subtitle repeated the verdict under it; it is
  now read to a screen reader only. The verdict title and what to do stay
  visible.
- **Sampler library:** "No samples yet" keeps its "how to add" sentence for a
  screen reader; the loading dots are a named status.

Left as they are:
- Long hints from the merged PRs (some plugin-face and recorder hints run to
  15 to 20 words). They are in the hint layer already; trimming each is a
  wording pass of its own.
- `IssueReporter`'s redaction line ("read it through before you send it"):
  a warning, so it stays visible.
- The audio-health verdict detail lines: they say what to do.
- `NodeShell`/`PanelHeader`/`Callout` `title`s are headings, not tooltips.

## Review round 1 (PR 229)

- **Explain panel over dialogs:** with explain on, bubbles step aside for the
  panel, which sat under a dialog's scrim. The panel now rises above every
  open oj-ui `Modal` (under toasts), so it stays the one place to read.
- **Hints reached by keyboard:** a label is not a tab stop, so its hint never
  heard focus. A settings row's hint now shows when the keyboard reaches the
  row's control; the Settings tabs carry their hint on the tab itself; the
  sampler's empty cue speaks when its "Load audio…" button is focused. No
  ARIA was added: the words were in the page for a screen reader already.
  Left: About's Kinds row and the empty cues on the looper, instrument and
  pads have no control of their own to focus (dropping and wiring are pointer
  acts); their sentence is in the page for a screen reader.
- **Native e2e:** two tauri-driver steps found the Export and Record buttons
  by `title`, which hints replaced. They now find them by accessible name
  (Export by its text in the sky band, Record by its `aria-label` in the
  Transport group). No other test, e2e or script folder locates by title.
- **Add-node menu test:** the test waited for the binding to go idle and then
  read the selection, but the menu row chooses the node only after its own add
  answers, a few microtasks later. It flaked the same way on canari. The test
  now waits for the choice itself; the assertion is unchanged.
