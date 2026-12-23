# The shell: one canvas, a dock, a pill

There is one canvas and it is the whole window. Everything else lies on it and gets out of the
way. The rules, in the order they win:

1. **The canvas is always there.** Nothing replaces it. The timeline is an add-on docked below
   it; the canvas runs on behind the dock and slides up to stay in view.
2. **A bare start.** A new project is a keyboard, a synth and a speaker, an empty timeline, and
   nothing to answer first. The first key pressed is a note.
3. **Show, then say.** A thing teaches by moving. Words and shortcuts live in one place, the
   hover hint and the Explain mode (`src/hints.ts`), never on the chrome.
4. **What is fine says nothing.** Status shows only when something is wrong, or when there is
   something to do about it.

---

## The first patch

`core/examples/start.oj`, opened by the page (`FIRST_EXAMPLE` in `src/core/web/webCore.ts`) and
by the desktop app (`src-tauri/src/core_engine/mod.rs`) alike, as "Untitled". With one `keys.in`
in the patch, the keys of the computer play it whichever card the hand is on (`playedNode`,
`src/core/coreKeys.ts`). A browser starts sound on a person's first touch, and that key is one.

## A card at rest

`packages/oj-ui/src/components/NodeShell/`, `NodeWrapper.tsx`, `src/components/Canvas/cardRoom.ts`.

A card shows its name, its face and the sockets in use. One click opens it in place: every socket
with its label, the rarely turned dials, the numbers. A cable coming near opens the sockets it
could land in, and so does keyboard focus. One card is open at a time; the canvas slides along so
that it stays clear of the dock, and slides back as it closes. Wires between two cards are one
cable until one of them is open.

## Going inside

`src/components/Canvas/flight.ts` (the way), `camera.ts` (its arithmetic), `miniature.ts` and
`Nodes/Porthole.tsx` (the window), `src/store/canvasNavigationStore.ts` (which level is in view).

- **The inside is in there.** A card you can go inside has a window with its inside in it, small,
  each card where it stands inside. Going in is one straight zoom into that window; coming out is
  the same way back, and ends at the card you went into.
- **Three hands on one door:** press the window, press `E`, or pinch into the card. Out again with
  `Escape`, the path in the top bar, or a pinch the other way.
- **It never makes you wait.** The level you go to is live at once: only the one you leave is a
  still picture (`[data-ghost]`, `inert`). Turning round half way takes the speed along. A pinch
  holds the way in the hand, and let go early it falls back.
- **The paper does not run out.** Between the dots new ones appear as you go deeper.
- Reduced motion: you are there at once.

## The dock

`src/components/Dock/`, `src/motion/spring.ts`, `src/store/uiViewStore.ts`.

- **One spring moves it.** Its height, the canvas behind it and the pill read
  one value, so they move as one thing. It can be caught in the air.
- **The edge is the handle.** Drag it to size the dock, throw it to open or shut it, press it to
  toggle. Pulled past its limits it stretches and comes back.
- **Shut, it is the song drawn small**, with the playhead running through it.
- **`Tab` opens and closes it, every time**, from the canvas, a card, a clip or a button that was
  just clicked. `Shift+Tab` starts walking the controls; from then `Tab` walks forward too,
  until a press of the pointer or `Escape` (`src/keymap/arbiter.ts`). Inside a dialog or a menu
  `Tab` is the browser's.
- **Whose keys answer** is `surface`: where the hands were last. Opening the dock puts them in
  the timeline, closing it puts them on the canvas, a press on either moves them there.
- **The empty timeline** is a low strip of ruled paper (`EmptyTimeline`) that grows once there is a song. A clip floats under the pointer;
  press and it is there, drag and it is as long as the drag.
- **A shut dock is `hidden` and `inert`**, so it never holds the tab order.
- Opening a clip's piano roll raises the dock and closing it gives the height back.
- Reduced motion: it arrives at once.

## The top corners

`src/components/Shell/Topbar.tsx`. No band; the canvas runs underneath and takes the pointer
between the controls. **Left:** the name of the app, which opens into File / Edit / View when a
hand comes near, and the way out of a node when inside one. **Right:** settings, undo and redo once
there is something to take back, and anything that is wrong. The project, versions, sharing and "?"
(the Explain mode) come when a hand comes near (`.oj-topbar__near`), and stay for a finger.

The topbar and the pill release focus after a pointer activation and keep it after a keyboard one
(`chromeFocus.ts`, by `event.detail`), so a click on chrome never keeps the keys from the music.

---

## Ports: named, reachable, and typed at rest

- **Every socket says what it is.** `Port` renders `role="button"` with an `aria-label` and
  the same words as a `title`, built from its type, its direction and the name its row
  prints beside it: *"Audio out — drag to connect, or press Enter"*, *"Control in — Level —
  drag to connect, or press Enter"*. `PortRow` forwards its label, so all fourteen
  faceplates get it without a prop threaded through any of them. A caller that knows better
  still wins — a gated port keeps its own "why this is inert" title.
- **The target is bigger than the drawing.** The well stays 18px, because that is the size a
  socket should read at; a concentric invisible ≥24px pad carries the pointer
  (`--oj-port-hit`). Nothing scales on hover: the thing you are aiming at never moves. The
  two places where the drawn size *is* the target — a `KeyTile`'s embedded socket, where the
  tile is the playable surface, and the MiniLab panel's dense control sockets — opt out by
  name.
- **The legend reads before the cable exists.** An idle socket is tinted with its own type
  at reduced chroma and goes full strength once something is plugged in. The previous rule
  ("an idle socket carries nothing, so it reads as nothing") confused the signal with the
  socket: what a port *may* carry is stamped on the connector, and it is exactly what the
  player needs while deciding where to drag.
- **One roving tab stop per card, not one per port.** `Tab` walks cards; `Arrow` keys walk
  that card's sockets. The piano roll already learned this — its notes used to be 128 stops
  and are now one — and that is the failure mode a naive "make it all tabbable" fix would
  have reproduced on the canvas. The stop is written straight to the DOM by `NodeCanvas`
  (one `MutationObserver`), because twenty-three faceplates render their own ports and the
  rule belongs in one place.
- **`Enter` arms, `Enter` lands, `Escape` drops.** A focused socket takes `Enter` to pick up
  a cable (the socket paints armed — the focus ring plus a filled core, the same picture the
  pointer path draws), `Tab`/arrows move to another card's socket, and `Enter` there
  completes. An incompatible target is refused *out loud* in the polite live region ("Two
  outputs cannot connect. Reach for an input.") rather than silently. Arming and landing
  dispatch the same pointer events the card already handles, so the keyboard route **is** the
  pointer route — ghost ports, instrument auto-expansion and the pending reconnect all behave
  identically, and `addConnection` is reached down exactly one path. An earlier keyboard
  route into `startConnecting` failed on `button === 0`; this one does not have that problem.

One thing deliberately stays out of the tab order: a `KeyTile`'s socket. There the *tile* is
the control and it names itself; a socket claiming `role="button"` inside it would nest one
control in another and fold its label into the key's own name.

**The cable grammar, in one line each (U5).** An **output** is a fan-out point with no
cardinality, so grabbing a connected output starts a **new** cable and every cable already
leaving it stays — one voice can feed the speaker and the looper at once. An **input** holds
exactly one cable, so grabbing a connected input **picks that cable up**: drop it on another
input and the cable's destination moves (announced "Moved cable from X to Y", one `Ctrl+Z`);
drop it on an output and the cable's *source* changes instead. Dropping onto an occupied audio
input replaces what was there, which is what `graphStore.addConnection` has always done and is
now reachable by mouse — a settled cable's 14px hit path goes inert for the duration of a drag,
so the drop always lands on the port underneath rather than on the wire drawn over it. A card
cannot be wired to itself, on either route: the executor compiles an acyclic schedule, so the
rule lives in `addConnection` where both the pointer and the keyboard read it.

A cable that is picked up hangs from its output in the hand. Dropped on paper it swings back to
where it was: `Delete` takes a cable out, a miss never does.

**Two cards brought together join.** Carry a card to the side of another that it has something
for, and both lean in while a cable reaches across; let go while it touches and they are
wired. The move and the cables are one `Ctrl+Z`. Only a card that still waits for a cable on
that side leans, so moving a wired patch around joins nothing. What goes where is `joinOf`
(`src/core/cables.ts`): sound, notes and pictures, and with notes the bend and the pedal of the
same name. Never another number, because that is somebody's dial.

There is no cable-**body** drag. `Cable`'s hit path is a *select* target (then `Delete`), not a
handle; the way to move a cable is its input end.

---

## The transport pill

`packages/oj-ui/src/components/TransportPill` (presentational) driven by
`src/components/Shell/TransportPillHost.tsx` (the wiring). One pill, riding on the dock's edge, or
low on the canvas when the dock is shut.

Zones appear only when they are **true**:

| Zone | When | Notes |
|---|---|---|
| Play / Stop | there is something to start or to hold | On the core that is a song, a `ctl.transport`, muted sound, or a patch that goes on by itself (`soundsByItself`). A patch only hands play has nothing to hold, so the button is not there. Shows **Stop only once the engine has confirmed it**. |
| Record | always | One press records, whatever is there: it starts a song if there is none and arms the first track if none is armed (`src/song/recordNow.ts`). |
| Return to start | a song or a transport | |
| `bar.beat` readout | a song or a transport | Click to type a position. Muted while a transport command is unconfirmed. |
| Tempo | a song or a transport | Drag `Δx/3` per BPM, `Shift` fine, `Alt` coarse, clamped 20–300, ONE `setTempo` on release. |
| Loop · Metronome | a song | Long-press or right-click the metronome for the count-in. |
| Meter | a song | Master output level. |

**One gesture.** The pill's play button and `Space` make the same call, so they can never
disagree.

**The attention pulse** exists for exactly one reason: the browser has not let sound through yet.
It is an expanding ring behind a button whose box never moves; under reduced motion it is a static
ring.

**Nothing here goes through React state per frame.** The `bar.beat` readout and the meter
are written straight onto the DOM from the app's ONE shared animation frame
(`Arrangement/sharedAnimationFrame`). A rolling transport costs zero renders.

**The glyph waits for the engine.** `arrangementStore.isPlaying` is optimistic — it flips
the instant `play()` is called, and when the engine never acknowledges, the 1.5s timeout
raises a `transportError` and leaves `isPlaying` TRUE. The pill is the one place a
performer looks to ask *is it running*, so a **Stop** glyph over a frozen playhead is the
worst lie it can tell. It shows **Stop** only when the transport is playing, nothing is
pending a start, and there is no live transport error:

| Store state | Glyph | Readout | A press means |
|---|---|---|---|
| `transportPending: 'play'` — start unconfirmed | Play | `--text-muted` | ask again (Esc stops) |
| `transportError` from a **play** — engine refused or went silent | Play + warning dot | — | ask again (Esc stops) |
| `transportError` from a **seek/stop** on a rolling song | Stop + warning dot | — | stop |
| a **record** start, confirmed or not | Stop | — | stop (finishes the take) |
| playing, confirmed | Stop | normal | stop |
| playing, `transportPending: 'seek'` mid-scrub | Stop | `--text-muted` | stop |

Confirmation is one `TransportFrame` away, so on a healthy engine the flip is a frame, not
a delay a hand can feel — and the next confirmed frame clears a transient error by itself.
Stopping is instant in the other direction: `isPlaying` goes false with the gesture.

**And the press agrees with the glyph.** The first two rows are the gap between what was
asked for and what was confirmed (`transportAwaitingEngine` in `arrangementStore`). The
glyph shows Play through them, so the gesture has to MEAN play: it calls `retryTransport`,
which re-issues the start. Asking `isPlaying` here instead is how a button labelled Play
came to *stop* the song (HA-03). The pill and Space read the same predicate — one owner,
so a label and its action cannot drift apart.

**The transport reports on the transport.** `transportError` used to render on the
arrangement's sky band and nowhere else, i.e. on a surface the player is not looking at
while they press Play on the canvas. It now rides the pill, and specifically the **play
button** — the control that wears the warning dot is the control a pointer hovers and a
keyboard lands on:

- a `--warning-ink` dot on the button (`data-transport-fault` on the host);
- the sentence appended to the **button's own `title`** (`TransportPill`'s `faultReason`),
  never the surrounding `role="group"`, where a hover shows "Play (space)" and a description
  is read on entry and never again;
- the same sentence as the **button's** `aria-describedby`.

The sky band mirrors it, but the sky band is part of the dock, which may be shut. The pill
carries a `polite` `role="status"` region that speaks exactly when the arrangement cannot;
the sentence is announced once, never twice.

**Which command went unanswered decides what is said.** A track with no instrument explains
why nothing SOUNDED, so it is named on a **play or record** timeout only. A seek, a stop or
a loop toggle that goes unacknowledged keeps the engine wording — blaming a track there is a
wrong accusation with a promise attached ("it will play") to a question nobody asked.

**And there is always a way to stop.** While a start is unconfirmed the button says Play and
its press asks again, which would otherwise leave a performer with no gesture that ends a
song the engine may still be sounding. **Esc** is that gesture: in the wedged state only, it
calls `stop()` unconditionally and the pill reads stopped. It is named in the button's
tooltip, because a gesture nothing on screen mentions is a gesture only its author knows.
A seek or stop timeout on a rolling song never enters this state at all — the glyph stays
Stop, so the ordinary gesture still works.

### The meter

`packages/oj-ui/src/components/Meter` — six bars, each a static track with a fill that
scales from one custom property, `--oj-meter-signal`. Above `0.99` it turns
`--accent-danger` and latches for 1.2s.

`Shell/masterSignal.ts` feeds it from the engine's existing per-node level stream:
`__master__` while a song is conducting, otherwise the loudest speaker node — the same
address the Speaker node's own meter reads. The value is published on a **dB scale**
(−60…0 dBFS → 0…1): a comfortably loud held note is about 0.02 RMS, which on a linear bar
is indistinguishable from silence.
