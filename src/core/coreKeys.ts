/**
 * Playing a served patch: the keys of the computer, the on-screen piano and
 * Web MIDI, sent as `note` requests to one `keys.in` or `midi.in` node.
 *
 * - **Which node.** `Play` on a face plays that node until `Esc` or `Play`
 *   again. Else the number keys choose, as in the old app (`keysModes.ts`):
 *   `2` to `9` play the `keys.in` of that number wherever the eyes are, until
 *   `1` or `Esc`; in mode `1` the `keys.in` chosen alone is played.
 * - **Numbers while playing.** `2 3 5 6 7 9 0` are black keys of the upper
 *   row, so while a node is played they play, `4` and `8` (between them) do
 *   nothing, `1` is mode 1 again, and `Shift` with a number changes the mode
 *   at once.
 * - **Which keys.** Found by where they lie (`event.code`), as a tracker does:
 *   `Z S X D C ...` from C3 and `Q 2 W 3 E ...` an octave up; `-` and `=` move
 *   the octave. Only those keys are taken; everything else keeps its meaning.
 * - **Rows.** A `keys.in` whose row output is wired (`row1` to `row3`) is
 *   played as the old app's keyboard: `Q` to `P` row 1 from C5, `A` to `L`
 *   row 2 from C4, `Z` to `/` row 3 from C3, a semitone a key, each note sent
 *   with its row so the engine gives it on that row's output too. The
 *   numbers are not notes there, so they change the mode, as they did.
 * - **The pedal.** In modes 2 to 9 Space is the sustain pedal (controller 64,
 *   the node's `sustain` output), as in the old app; in mode 1 it is the
 *   transport's.
 * - **Nothing is left sounding.** Every key this page holds is let go when the
 *   page loses the keyboard, is hidden or closed, or stops playing that node.
 *   (The engine lets a closed page's keys go too.)
 * - **Not edits.** A note is not an op: not written, not in undo.
 */

import { create } from 'zustand';
import type { CoreSession } from './CoreSession';
import { capOf, learnCap, readCaps } from './keyCaps';
import { midiLine, noteLine } from './coreLive';
import { getBindingSets } from '../keymap/registry';
import { useAudioStore } from '../store/audioStore';
import { matchesKeyCombo, useKeybindingsStore, type KeyCombo } from '../store/keybindingsStore';
import { useArrangementStore } from '../store/arrangementStore';
import { useEditingContextStore } from '../store/editingContextStore';
import { useUiViewStore } from '../store/uiViewStore';
import { FIRST_KEYS_MODE, holdOf, keyOfHold, keysOfHolds, LAST_KEYS_MODE, nextHolds, nodeOfMode } from './keysModes';

/** Kinds a person plays into. */
export const PLAYABLE_KINDS: ReadonlySet<string> = new Set(['keys.in', 'midi.in']);

/** The lower row from C3 (48), by physical key. */
const LOWER: readonly string[] = [
    'KeyZ', 'KeyS', 'KeyX', 'KeyD', 'KeyC', 'KeyV', 'KeyG', 'KeyB', 'KeyH', 'KeyN', 'KeyJ', 'KeyM',
    'Comma', 'KeyL', 'Period', 'Semicolon', 'Slash',
];
/** The upper row from C4 (60), by physical key. `-` and `=` are the octave, so F#5 has no key. */
const UPPER: readonly string[] = [
    'KeyQ', 'Digit2', 'KeyW', 'Digit3', 'KeyE', 'KeyR', 'Digit5', 'KeyT', 'Digit6', 'KeyY', 'Digit7', 'KeyU',
    'KeyI', 'Digit9', 'KeyO', 'Digit0', 'KeyP', 'BracketLeft',
];

/** The key a physical key plays at octave shift 0, or `undefined`. */
export function keyForCode(code: string): number | undefined {
    const lower = LOWER.indexOf(code);
    if (lower >= 0) return 48 + lower;
    const upper = UPPER.indexOf(code);
    if (upper >= 0) return 60 + upper;
    if (code === 'BracketRight') return 79;
    return undefined;
}

/** The old keyboard's rows, by physical key: `Q` to `P`, `A` to `L`, `Z` to `/`. */
export const ROW_CODES: readonly (readonly string[])[] = [
    ['KeyQ', 'KeyW', 'KeyE', 'KeyR', 'KeyT', 'KeyY', 'KeyU', 'KeyI', 'KeyO', 'KeyP'],
    ['KeyA', 'KeyS', 'KeyD', 'KeyF', 'KeyG', 'KeyH', 'KeyJ', 'KeyK', 'KeyL'],
    ['KeyZ', 'KeyX', 'KeyC', 'KeyV', 'KeyB', 'KeyN', 'KeyM', 'Comma', 'Period', 'Slash'],
];

/** The key each row starts on at octave shift 0: C5, C4 and C3, the old On-Screen Keys' octaves. */
export const ROW_BASES: readonly number[] = [72, 60, 48];

/** The row (1 to 3) and key a physical key plays as a row at octave shift 0, or `undefined`. */
export function rowKeyForCode(code: string): { row: number; key: number } | undefined {
    for (const [i, codes] of ROW_CODES.entries()) {
        const at = codes.indexOf(code);
        if (at >= 0) return { row: i + 1, key: ROW_BASES[i]! + at };
    }
    return undefined;
}

/** The letter a physical key shows, for the hint on a piano key: one that is no way in or out now ({@link doorsNow}). */
export function labelForKey(key: number, octave: number, doors: readonly KeyCombo[] = []): string | undefined {
    const at = key - 12 * octave;
    return [UPPER[at - 60], LOWER[at - 48]].flatMap((code) => (code ? [capOf(code)] : [])).find((cap) => !doors.some((door) => door.key.toUpperCase() === cap && !door.ctrl && !door.meta && !door.shift && !door.alt));
}

export interface CoreKeysState {
    /** The node `Play` was pressed on, or `null`. */
    playing: string | null;
    /** The node the keys of the computer play now ({@link playedNode}). */
    played: string | null;
    /** The node they played last, for as long as nothing else says which: the one in hand. */
    hand: string | null;
    /** The keys that go into or out of a group or to another keyboard now, and so are no notes ({@link doorsNow}). */
    doors: readonly KeyCombo[];
    /** Octave shift, -3 to 3. */
    octave: number;
    /** Keys this page holds down, by node, each once. */
    down: Readonly<Record<string, readonly number[]>>;
    /** The same with their rows (`keysModes.holdOf`): one key may be down on two rows. */
    holds: Readonly<Record<string, readonly number[]>>;
    /** The MIDI devices passed on, by node. */
    midi: Readonly<Record<string, readonly string[]>>;
    /** Why Web MIDI could not be used, by node. */
    midiProblem: Readonly<Record<string, string>>;
    /** The number key of each `keys.in` of the top level (`keysModes.ts`). */
    modes: ReadonlyMap<string, number>;
    /** Every `keys.in` inside a group, as the engine runs it: `group/keys`. */
    inside: readonly string[];
    /** The node whose sustain pedal this page holds down (Space, or the face's Space key), or `null`. */
    pedal: string | null;
}

const NOTHING: CoreKeysState = { playing: null, played: null, hand: null, doors: [], octave: 0, down: {}, holds: {}, midi: {}, midiProblem: {}, modes: new Map(), inside: [], pedal: null };

export const useCoreKeys = create<CoreKeysState>(() => NOTHING);

/** The mode the number keys chose: 1, or 2 to 9 (`audioStore.currentMode`, shared with the help panel). */
export function currentKeysMode(): number {
    return useAudioStore.getState().currentMode;
}

/** The `keys.in` the current mode plays, or null in mode 1 or a mode no node holds. */
export function modeNode(): string | null {
    const mode = currentKeysMode();
    return mode >= FIRST_KEYS_MODE && mode <= LAST_KEYS_MODE ? nodeOfMode(useCoreKeys.getState().modes, mode) : null;
}

/** Whether the current mode is a number no `keys.in` holds: the help panel's `!`. */
function settleUnassigned(): void {
    const mode = currentKeysMode();
    const unassigned = mode >= FIRST_KEYS_MODE && mode <= LAST_KEYS_MODE && modeNode() === null;
    if (useAudioStore.getState().isModeUnassigned !== unassigned) useAudioStore.setState({ isModeUnassigned: unassigned });
}

/** Take the numbers of the `keys.in` nodes as the patch now gives them. */
export function setKeysModes(modes: ReadonlyMap<string, number>): void {
    // In order: where two share a number, the first plays it (`nodeOfMode`).
    const had = [...useCoreKeys.getState().modes];
    if (had.length === modes.size && [...modes].every(([id, n], i) => had[i]?.[0] === id && had[i]?.[1] === n)) return;
    useCoreKeys.setState({ modes });
    settleUnassigned();
}

/** Take the `keys.in` nodes inside groups, as the patch now gives them. */
export function setKeysInside(inside: readonly string[]): void {
    if (!same(useCoreKeys.getState().inside, inside)) useCoreKeys.setState({ inside });
}

const same = <T,>(a: readonly T[], b: readonly T[]): boolean => a.length === b.length && a.every((item, i) => item === b[i]);

/** Change mode: the keys held are let go, and `Play` gives way to the number. */
export function setKeysMode(mode: number): void {
    if (useCoreKeys.getState().playing !== null) {
        releaseAll();
        useCoreKeys.setState({ playing: null });
    }
    useAudioStore.getState().setCurrentMode(mode);
    settleUnassigned();
}

/** The default velocity of a key of the computer, which has no touch. */
export const KEY_VELOCITY = 0.8;

/** The session notes go to; set by `installCoreKeys`. */
let target: CoreSession | null = null;

function setHolds(node: string, now: readonly number[]): void {
    const { down, holds } = useCoreKeys.getState();
    const nextDown = { ...down };
    const nextHeld = { ...holds };
    if (now.length) {
        nextDown[node] = keysOfHolds(now);
        nextHeld[node] = now;
    } else {
        delete nextDown[node];
        delete nextHeld[node];
    }
    useCoreKeys.setState({ down: nextDown, holds: nextHeld });
}

/**
 * Press a key on a node, on a row of the computer's keyboard (1 to 3) or on
 * none (0). A key already down on that row is not pressed again; on none, a
 * key already down at all. Two rows may hold one key: each is let go on its
 * own (`releaseKey` with its row).
 */
export function pressKey(node: string, key: number, velocity = KEY_VELOCITY, row = 0): void {
    if (!target || key < 0 || key > 127) return;
    const holds = useCoreKeys.getState().holds[node] ?? [];
    if (row ? holds.includes(holdOf(key, row)) : holds.some((h) => keyOfHold(h) === key)) return;
    setHolds(node, nextHolds(holds, 'on', key, row));
    void target.note(noteLine(node, { what: 'on', key, velocity, ...(row ? { row } : {}) }));
}

/** What holds the pedal down: Space on the computer, or a pointer on the face's Space key. */
export type PedalHolder = 'keys' | 'pointer';

/** Who holds the pedal of `useCoreKeys.pedal` now: it comes up when the last lets go. */
const pedalHeldBy = new Set<PedalHolder>();

/** The sustain pedal of a node goes down: controller 64, its `sustain` output. One node at a time. */
export function pressPedal(node: string, by: PedalHolder = 'keys'): void {
    const had = useCoreKeys.getState().pedal;
    if (!target) return;
    if (had !== node && had) releasePedal();
    pedalHeldBy.add(by);
    if (had === node) return;
    useCoreKeys.setState({ pedal: node });
    void target.note(noteLine(node, { what: 'cc', controller: 64, amount: 1 }));
}

/** The pedal this page holds comes up: once `by` lets go, if nothing else holds it; at once with no `by`. */
export function releasePedal(by?: PedalHolder): void {
    const node = useCoreKeys.getState().pedal;
    if (!node) return;
    if (by) pedalHeldBy.delete(by);
    else pedalHeldBy.clear();
    if (pedalHeldBy.size) return;
    useCoreKeys.setState({ pedal: null });
    void target?.note(noteLine(node, { what: 'cc', controller: 64, amount: 0 }));
}

/** Let a key go: on its row alone, or with no row (0) on every row. */
export function releaseKey(node: string, key: number, row = 0): void {
    const holds = useCoreKeys.getState().holds[node] ?? [];
    const now = nextHolds(holds, 'off', key, row);
    if (now === holds) return;
    setHolds(node, now);
    void target?.note(noteLine(node, { what: 'off', key, ...(row ? { row } : {}) }));
}

/** Let every key this page holds go: on blur, hide, close, and when playing stops. */
export function releaseAll(): void {
    releasePedal();
    const down = useCoreKeys.getState().down;
    useCoreKeys.setState({ down: {}, holds: {} });
    for (const [node, keys] of Object.entries(down)) {
        for (const key of keys) void target?.note(noteLine(node, { what: 'off', key }));
    }
}

/** Start or stop playing a node with the keys of the computer. */
export function togglePlaying(node: string): void {
    const playing = useCoreKeys.getState().playing === node ? null : node;
    releaseAll();
    useCoreKeys.setState({ playing });
}

/** Whether the letters are the timeline's tools: something in it is chosen, or a clip is open in its editor. */
function toolsInHand(): boolean {
    const { surface } = useUiViewStore.getState();
    if (surface !== 'arrangement') return surface !== 'canvas';
    const { clipIds, noteIds, sectionIds, timeRange } = useEditingContextStore.getState().viewports.arrangement.selection;
    return clipIds.length > 0 || noteIds.length > 0 || sectionIds.length > 0 || timeRange !== null;
}

/**
 * The node the keys of the computer play now: `Play`'s, the mode's, or in mode
 * 1 the `keys.in` chosen alone, by itself or as the one in the group chosen.
 * Else one in the group on view (`viewed`) plays, and else one of the patch:
 * the first key pressed in a new patch is a note, and neither a hand on another
 * card, nor grouping it, nor going inside silences it. Of several it is the one
 * played last, else the first: a keyboard that somebody adds takes nothing from
 * the hands.
 * In mode 1 the letters are the timeline's tools while something in it is
 * chosen to use them on: a hand that only puts the playhead somewhere goes on
 * playing, and so does a recording.
 */
export function playedNode(selected: ReadonlySet<string>, kindOf: (id: string) => string | undefined, viewed: string | null = null): string | null {
    const playing = useCoreKeys.getState().playing;
    if (playing && kindOf(playing) && PLAYABLE_KINDS.has(kindOf(playing)!)) return playing;
    const moded = modeNode();
    if (moded && kindOf(moded) === 'keys.in') return moded;
    // A number no keyboard holds plays nothing, as in the old app: press 1.
    if (currentKeysMode() !== 1) return null;
    if (toolsInHand() && !useArrangementStore.getState().isRecording) return null;
    const { modes, inside, hand } = useCoreKeys.getState();
    const inHand = (ids: readonly string[]) => (hand !== null && ids.includes(hand) ? hand : (ids[0] ?? null));
    const within = (group: string | null) => (group === null ? null : inHand(inside.filter((id) => id.startsWith(`${group}/`))));
    const chosen = selected.size === 1 ? [...selected][0]! : null;
    if (chosen && kindOf(chosen) === 'keys.in') return chosen;
    const node = within(chosen) ?? within(viewed) ?? inHand(modes.size ? [...modes.keys()] : inside);
    return node && kindOf(node) === 'keys.in' ? node : null;
}

/**
 * The keys that stay the way into the group chosen and out of the one on view,
 * and from one of several keyboards to another by its number, while a keyboard
 * plays by itself: the letters' notes are on the other row too. A
 * `keys.in` chosen, `Play` or a number takes every letter for a note.
 */
export function doorsNow(selected: ReadonlySet<string>, kindOf: (id: string) => string | undefined, viewed: string | null): KeyCombo[] {
    const { playing, modes } = useCoreKeys.getState();
    if (playing || currentKeysMode() !== 1) return [];
    const chosen = selected.size === 1 ? kindOf([...selected][0]!) : undefined;
    if (chosen === 'keys.in') return [];
    const { getBinding } = useKeybindingsStore.getState();
    const onCanvas = useUiViewStore.getState().surface === 'canvas';
    return [
        onCanvas && chosen?.startsWith('group.') && getBinding('canvas.enterNode'),
        onCanvas && viewed !== null && getBinding('canvas.exitLevel'),
        ...(modes.size > 1 ? [...modes.values()].map((number) => getBinding(`mode.${number}`)) : []),
    ].filter((door) => door !== undefined && door !== false);
}

/**
 * Whether a key is someone else's: typed into a field, or meant for a
 * chooser that has focus (a device list's typeahead, a menu's rows). The ring
 * of a card takes arrows only: the other hand plays on.
 */
function typing(event: KeyboardEvent): boolean {
    const element = event.target as HTMLElement | null;
    if (!element || typeof element.closest !== 'function') return false;
    return Boolean(element.closest('input, textarea, select, [contenteditable=""], [contenteditable="true"], [role="dialog"], [role="combobox"], [role="listbox"], [role="menu"]:not(.card-ring)'));
}

/** Enter, Space and Esc answer a dropped file that has the focus (`AddonAsks`); the letters still play. */
function answersAsk(event: KeyboardEvent): boolean {
    return ['Enter', 'NumpadEnter', 'Space', 'Escape'].includes(event.code) && event.target instanceof Element && event.target.closest('.addon-ask') !== null;
}

/** Whether something open holds the keyboard (a modal binding set: a dialog, a picker): it, not the notes, has the keys. */
function heldByModal(): boolean {
    return getBindingSets().some((set) => set.scope === 'modal');
}

interface Accessing {
    inputs: Map<string, { name: string; onmidimessage: ((event: { data: Uint8Array }) => void) | null }>;
    onstatechange: ((event: unknown) => void) | null;
}

/** MIDI accesses, by node: kept so that a second press of `MIDI` stops passing them on. */
const passing = new Map<string, Accessing>();

/**
 * Pass what the browser's MIDI devices play to a node (`note <node> midi ...`),
 * or stop. Asks the browser for MIDI the first time.
 */
export async function toggleWebMidi(node: string): Promise<void> {
    const had = passing.get(node);
    if (had) {
        for (const input of had.inputs.values()) input.onmidimessage = null;
        had.onstatechange = null;
        passing.delete(node);
        const midi = { ...useCoreKeys.getState().midi };
        delete midi[node];
        useCoreKeys.setState({ midi });
        void target?.note(noteLine(node, { what: 'all' }));
        return;
    }
    const ask = (navigator as Navigator & { requestMIDIAccess?: () => Promise<unknown> }).requestMIDIAccess;
    const problem = (text: string) => useCoreKeys.setState({ midiProblem: { ...useCoreKeys.getState().midiProblem, [node]: text } });
    if (!ask) {
        problem('This browser has no Web MIDI. The engine can open MIDI devices itself: a midi.in node takes them.');
        return;
    }
    let access: Accessing;
    try {
        access = (await ask.call(navigator)) as Accessing;
    } catch (error) {
        problem(`MIDI was not allowed: ${error instanceof Error ? error.message : String(error)}`);
        return;
    }
    const listen = () => {
        const names: string[] = [];
        for (const input of access.inputs.values()) {
            names.push(input.name);
            input.onmidimessage = (event) => {
                const line = midiLine(node, event.data);
                if (line) void target?.note(line);
            };
        }
        useCoreKeys.setState({ midi: { ...useCoreKeys.getState().midi, [node]: names } });
    };
    access.onstatechange = listen;
    passing.set(node, access);
    const midiProblem = { ...useCoreKeys.getState().midiProblem };
    delete midiProblem[node];
    useCoreKeys.setState({ midiProblem });
    listen();
}

/**
 * Take the keys of the computer for one session. `chosen` says which node
 * they play now (see {@link playedNode}); `velocity` how hard a key is
 * pressed (Settings, Audio: Key velocity); `rows` whether a node is played
 * as three rows (a row output of it is wired, `keysModes.playsRows`); `doors`
 * which keys are left to the canvas ({@link doorsNow}).
 * Returns the function that lets go.
 */
export function installCoreKeys(
    session: CoreSession,
    chosen: () => string | null,
    onChoiceChange: (listener: () => void) => () => void,
    velocity: () => number = () => KEY_VELOCITY,
    rows: (node: string) => boolean = () => false,
    doors: () => readonly KeyCombo[] = () => [],
): () => void {
    target = session;
    const held = new Map<string, { node: string; key: number; row: number }>();

    void readCaps();
    const down = (event: KeyboardEvent) => {
        learnCap(event);
        // A key let go is always heard (`up`), so a note held before is never stuck.
        if (event.ctrlKey || event.metaKey || event.altKey || typing(event) || answersAsk(event) || heldByModal()) return;
        const take = () => {
            event.preventDefault();
            event.stopImmediatePropagation();
        };
        // A key that began as a note stays one until it is let go, whatever it has come to mean since.
        if (event.repeat && held.has(event.code)) {
            take();
            return;
        }
        const number = /^Digit([1-9])$/.exec(event.code);
        // Shift and a number: that mode at once, even with the hands on the notes.
        if (number && event.shiftKey) {
            take();
            if (!event.repeat) setKeysMode(Number(number[1]));
            return;
        }
        // Esc is mode 1 again, even from a number no keyboard holds.
        if (event.code === 'Escape' && (useCoreKeys.getState().playing || currentKeysMode() !== 1)) {
            setKeysMode(1);
            take();
            return;
        }
        const node = chosen();
        if (!node || doors().some((door) => matchesKeyCombo(event, door))) return;
        // In a keyboard mode Space is the pedal, as in the old app; in mode 1 the transport's.
        if (event.code === 'Space' && !event.shiftKey && currentKeysMode() !== 1) {
            take();
            if (!event.repeat) pressPedal(node);
            return;
        }
        const asRows = rows(node);
        // The numbers that are not notes: 1 is mode 1 again; 4 and 8 lie
        // between black keys, so a slip there changes nothing. Played as
        // rows, no number is a note, and each picks its mode, as it did.
        if (number && (asRows || keyForCode(event.code) === undefined)) {
            take();
            if ((asRows || number[1] === '1') && !event.repeat) setKeysMode(Number(number[1]));
            return;
        }
        if (event.code === 'Minus' || event.code === 'Equal') {
            const octave = Math.max(-3, Math.min(3, useCoreKeys.getState().octave + (event.code === 'Equal' ? 1 : -1)));
            useCoreKeys.setState({ octave });
            event.preventDefault();
            event.stopImmediatePropagation();
            return;
        }
        const tracked = keyForCode(event.code);
        const played = asRows ? rowKeyForCode(event.code) : tracked === undefined ? undefined : { row: 0, key: tracked };
        if (played === undefined || event.shiftKey) return;
        // Taken from everything else on the page: a played Z is not a shortcut.
        event.preventDefault();
        event.stopImmediatePropagation();
        if (event.repeat || held.has(event.code)) return;
        const key = played.key + 12 * useCoreKeys.getState().octave;
        held.set(event.code, { node, key, row: played.row });
        pressKey(node, key, velocity(), played.row);
    };
    const up = (event: KeyboardEvent) => {
        if (event.code === 'Space' && useCoreKeys.getState().pedal) {
            event.preventDefault();
            event.stopImmediatePropagation();
            releasePedal('keys');
            return;
        }
        const was = held.get(event.code);
        if (!was) return;
        held.delete(event.code);
        event.preventDefault();
        event.stopImmediatePropagation();
        releaseKey(was.node, was.key, was.row);
    };
    const letGo = () => {
        held.clear();
        releaseAll();
    };
    const hidden = () => {
        if (document.visibilityState === 'hidden') letGo();
    };
    window.addEventListener('keydown', down, true);
    window.addEventListener('keyup', up, true);
    window.addEventListener('blur', letGo);
    window.addEventListener('pagehide', letGo);
    document.addEventListener('visibilitychange', hidden);
    // When the chosen node changes, keys held on the old one are let go.
    let last = chosen();
    useCoreKeys.setState({ played: last, hand: last, doors: doors() });
    const follow = () => {
        const now = chosen();
        const open = doors();
        if (!same(useCoreKeys.getState().doors, open)) useCoreKeys.setState({ doors: open });
        if (now === last) return;
        last = now;
        // The notes only: a key still down began as one, so its repeats must not reach the canvas.
        releaseAll();
        useCoreKeys.setState({ played: now, ...(now ? { hand: now } : {}) });
    };
    const offHands = useUiViewStore.subscribe((state, before) => { if (state.surface !== before.surface) follow(); });
    const offPicked = useEditingContextStore.subscribe((state, before) => { if (state.viewports.arrangement.selection !== before.viewports.arrangement.selection) follow(); });
    const offTake = useArrangementStore.subscribe((state, before) => { if (state.isRecording !== before.isRecording) follow(); });
    const offChoice = onChoiceChange(follow);
    const offPlaying = useCoreKeys.subscribe(follow);
    const offBindings = useKeybindingsStore.subscribe(follow);
    // A number pressed when no node is played reaches the app's `mode.<n>` binding.
    const offMode = useAudioStore.subscribe((state, before) => {
        if (state.currentMode === before.currentMode) return;
        settleUnassigned();
        follow();
    });
    return () => {
        letGo();
        offChoice();
        offHands();
        offPicked();
        offTake();
        offPlaying();
        offBindings();
        offMode();
        for (const node of [...passing.keys()]) void toggleWebMidi(node);
        window.removeEventListener('keydown', down, true);
        window.removeEventListener('keyup', up, true);
        window.removeEventListener('blur', letGo);
        window.removeEventListener('pagehide', letGo);
        document.removeEventListener('visibilitychange', hidden);
        if (target === session) target = null;
        useCoreKeys.setState(NOTHING);
    };
}
