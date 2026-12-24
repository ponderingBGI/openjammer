/**
 * Playing a served patch: the keys of the computer, the on-screen piano and
 * Web MIDI, sent as `note` requests to one `keys.in` or `midi.in` node.
 *
 * - **Which node.** One that is switched on, and no other: with none on, every
 *   key is a shortcut. The number keys switch, as in the old app
 *   (`keysModes.ts`): `2` to `9` play the `keys.in` of that number wherever the
 *   eyes are, until `1` or `Esc`, and so does a press on the number on its
 *   card.
 * - **Numbers while playing.** `2 3 5 6 7 9 0` are black keys of the upper
 *   row, so while a node is played they play, `4` and `8` (between them) do
 *   nothing, `1` is mode 1 again, and `Shift` with a number changes the mode
 *   at once.
 * - **None on.** A letter that does nothing on the page is counted (`missed`),
 *   also one that would not be a note: who tries a letter wants to play. The
 *   cards answer it by showing how.
 * - **Which keys.** Found by where they lie (`event.code`), as a tracker does:
 *   `Z S X D C ...` from C3 and `Q 2 W 3 E ...` an octave up; `-` and `=` move
 *   the octave. Only those keys are taken; everything else keeps its meaning.
 *   `L` is not one of them: it loops the song, and its C#4 is on `2`.
 * - **Shift.** With Shift a letter is never a note, but its shortcut
 *   (`keymap/arbiter.ts`); {@link keysNow} says so where a shortcut is shown.
 * - **Rows.** A `keys.in` with rows chosen on its card, or with a row output
 *   wired (`row1` to `row3`), is played as the old app's keyboard: `Q` to `P`
 *   row 1 from C5, `A` to `L` row 2 from C4, `Z` to `/` row 3 from C3, a
 *   semitone a key, each note sent with its row so the engine gives it on that
 *   row's output too. Only its rows sound (`keysModes.rowsOf`). The numbers are
 *   not notes there, so they change the mode, as they did.
 * - **Drums.** Where all it plays is a drum kit, or sounds that are pads, a
 *   column of letters is one drum, on each row that sounds, and the octave
 *   changes nothing (`keysOnDrums.ts`). The numbers are no notes there either.
 * - **The pedal.** Played as rows, Space is the sustain pedal (controller 64,
 *   the node's `sustain` output): the card shows it as a key. Else Space
 *   plays and stops the song, as everywhere.
 * - **Nothing is left sounding.** Every key this page holds is let go when the
 *   page loses the keyboard, is hidden or closed, or stops playing that node.
 *   (The engine lets a closed page's keys go too.)
 * - **Not edits.** A note is not an op: not written, not in undo.
 */

import { create } from 'zustand';
import type { CoreSession } from './CoreSession';
import { capOf, learnCap, readCaps } from './keyCaps';
import { noteLine } from './coreLive';
import { getBindingSets } from '../keymap/registry';
import { useAudioStore } from '../store/audioStore';
import { holdOf, keyOfHold, keysOfHolds, nextHolds, nodeOfMode } from './keysModes';

/** Kinds a person plays into. */
export const PLAYABLE_KINDS: ReadonlySet<string> = new Set(['keys.in', 'midi.in']);

/** The lower row from C3 (48), by physical key. */
const LOWER: readonly (string | null)[] = [
    'KeyZ', 'KeyS', 'KeyX', 'KeyD', 'KeyC', 'KeyV', 'KeyG', 'KeyB', 'KeyH', 'KeyN', 'KeyJ', 'KeyM',
    'Comma', null, 'Period', 'Semicolon', 'Slash',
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

/** What a physical key plays on the keyboard that is on: `row` 0 is a piano. Nothing with none on, and on a row that is not chosen. */
function playedBy(code: string): { row: number; key: number } | undefined {
    const node = modeNode();
    if (!node) return undefined;
    const { rows: chosen, drums, octave } = useCoreKeys.getState();
    const rows = chosen.get(node);
    const hit = drums.get(node);
    if (rows || hit) {
        const on = rowKeyForCode(code);
        if (!on || (rows ? !rows.includes(String(on.row)) : code === 'KeyL')) return undefined;
        const key = hit ? hit.keys[on.key - ROW_BASES[on.row - 1]!] : on.key + 12 * octave;
        return key === undefined ? undefined : { row: rows ? on.row : 0, key };
    }
    const key = keyForCode(code);
    return key === undefined ? undefined : { row: 0, key: key + 12 * octave };
}

/** A shortcut as it is pressed now: a letter that is a note on the keyboard that is on needs Shift. */
export function keysNow(keys: string): string {
    return /^[A-Z]$/.test(keys) && ROW_CODES.flat().some((code) => capOf(code) === keys && playedBy(code)) ? `Shift+${keys}` : keys;
}

/** The letter a physical key shows, for the hint on a piano key. */
export function labelForKey(key: number, octave: number): string | undefined {
    const at = key - 12 * octave;
    const code = UPPER[at - 60] ?? LOWER[at - 48];
    return code && capOf(code);
}

/** A card that is hit rather than played, and the key of the drum under each column of letters. */
export interface OnDrums {
    card: string;
    keys: readonly number[];
}

interface CoreKeysState {
    /** The node the keys of the computer play now ({@link modeNode}). */
    played: string | null;
    /** Octave shift, -3 to 3. */
    octave: number;
    /** Keys this page holds down, by node, each once. */
    down: Readonly<Record<string, readonly number[]>>;
    /** The same with their rows (`keysModes.holdOf`): one key may be down on two rows. */
    holds: Readonly<Record<string, readonly number[]>>;
    /** The number key of each `keys.in` (`keysModes.ts`). */
    modes: ReadonlyMap<string, number>;
    /** The rows that sound on each `keys.in`, inside groups too; none for one played as a piano (`keysModes.rowsOf`). */
    rows: ReadonlyMap<string, string>;
    /** What each `keys.in` hits, where that is all it plays (`keysOnDrums.ts`). */
    drums: ReadonlyMap<string, OnDrums>;
    /** The node whose sustain pedal this page holds down (Space, or the face's Space key), or `null`. */
    pedal: string | null;
    /** How often a letter was pressed that did nothing, for no keyboard was on. */
    missed: number;
}

const NOTHING: CoreKeysState = { played: null, octave: 0, down: {}, holds: {}, modes: new Map(), rows: new Map(), drums: new Map(), pedal: null, missed: 0 };

export const useCoreKeys = create<CoreKeysState>(() => NOTHING);

/** The mode the number keys chose: 1, or that of a `keys.in` (`audioStore.currentMode`, shared with the help panel). */
function currentKeysMode(): number {
    return useAudioStore.getState().currentMode;
}

/** The `keys.in` the current mode plays, or null in mode 1. */
export function modeNode(): string | null {
    return nodeOfMode(useCoreKeys.getState().modes, currentKeysMode());
}

const sameMap = <V,>(a: ReadonlyMap<string, V>, b: ReadonlyMap<string, V>, same: (one: V, other: V) => boolean = Object.is): boolean => {
    // In order: where two share a number, the first plays it (`nodeOfMode`).
    const had = [...a];
    return had.length === b.size && [...b].every(([id, value], i) => had[i]?.[0] === id && same(had[i]![1], value));
};

/** How long a keyboard that is on may be out of the patch: grouping it, or an undo, takes it out and puts it back line by line. */
export const KEYS_GONE_MS = 1000;
let gone: ReturnType<typeof setTimeout> | undefined;

/**
 * Take the numbers of the `keys.in` nodes as the patch now gives them. While
 * the one that is on is gone the keys are shortcuts, and once it stays gone
 * nothing is on: the next keyboard with its number is not on by itself.
 */
export function setKeysModes(modes: ReadonlyMap<string, number>): void {
    if (sameMap(useCoreKeys.getState().modes, modes)) return;
    useCoreKeys.setState({ modes });
    clearTimeout(gone);
    if (currentKeysMode() !== 1 && modeNode() === null) gone = setTimeout(() => setKeysMode(1), KEYS_GONE_MS);
}

/** Take the rows that sound on each `keys.in`, as the patch now gives them. */
export function setKeysRows(rows: ReadonlyMap<string, string>): void {
    if (!sameMap(useCoreKeys.getState().rows, rows)) useCoreKeys.setState({ rows });
}

/** Take what each `keys.in` hits, as the patch now has it. */
export function setKeysDrums(drums: ReadonlyMap<string, OnDrums>): void {
    const same = (one: OnDrums, other: OnDrums) => one.card === other.card && one.keys.join() === other.keys.join();
    if (!sameMap(useCoreKeys.getState().drums, drums, same)) useCoreKeys.setState({ drums });
}

/** Change mode. A number no keyboard holds changes nothing. */
export function setKeysMode(mode: number): void {
    if (mode !== 1 && nodeOfMode(useCoreKeys.getState().modes, mode) === null) return;
    useAudioStore.getState().setCurrentMode(mode);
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
type PedalHolder = 'keys' | 'pointer';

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
function releaseAll(): void {
    releasePedal();
    const down = useCoreKeys.getState().down;
    useCoreKeys.setState({ down: {}, holds: {} });
    for (const [node, keys] of Object.entries(down)) {
        for (const key of keys) void target?.note(noteLine(node, { what: 'off', key }));
    }
}

/** Switch a `keys.in` on or off. */
export function toggleKeys(node: string): void {
    setKeysMode(useCoreKeys.getState().played === node ? 1 : useCoreKeys.getState().modes.get(node) ?? 1);
}

/**
 * Whether a key is someone else's: typed into a field, or meant for a
 * chooser that has focus (a device list's typeahead, a menu's rows). The ring
 * of a card takes arrows only: the other hand plays on.
 */
function typing(event: KeyboardEvent): boolean {
    const element = event.target as HTMLElement | null;
    if (!element || typeof element.closest !== 'function') return false;
    return Boolean(element.closest('input:not([type="checkbox"], [type="range"]), textarea, select, [contenteditable=""], [contenteditable="true"], [role="dialog"], [role="combobox"], [role="listbox"]:not(.sound-shelf__list), [role="menu"]:not(.tool-ring)'));
}

/** Count a letter no keyboard was on for, once the page is done with it: one that was a shortcut is not missed. */
function missedNote(event: KeyboardEvent): void {
    const { modes, missed } = useCoreKeys.getState();
    if (event.defaultPrevented || modes.size === 0 || modeNode()) return;
    useCoreKeys.setState({ missed: missed + 1 });
}

/** Enter and Esc answer a dropped file that has the focus (`AddonAsks`), and Space a button on it; the letters still play. */
function answersAsk(event: KeyboardEvent): boolean {
    if (!(event.target instanceof Element) || !event.target.closest('.addon-ask')) return false;
    return ['Enter', 'NumpadEnter', 'Escape'].includes(event.code) || (event.code === 'Space' && !event.target.matches('.addon-ask'));
}

/** Whether something open holds the keyboard (a modal binding set: a dialog, a picker): it, not the notes, has the keys. */
function heldByModal(): boolean {
    return getBindingSets().some((set) => set.scope === 'modal');
}

/**
 * Take the keys of the computer for one session. They play the `keys.in` that
 * is switched on ({@link modeNode}); with none on they are shortcuts, whatever
 * is on the canvas. `velocity` says how hard a key is pressed (Settings,
 * Audio: Key velocity).
 * Returns the function that lets go.
 */
export function installCoreKeys(
    session: CoreSession,
    velocity: () => number = () => KEY_VELOCITY,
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
        // Esc is mode 1 again.
        if (event.code === 'Escape' && currentKeysMode() !== 1) {
            setKeysMode(1);
            take();
            return;
        }
        const node = modeNode();
        if (!node) {
            if (!event.repeat && !event.shiftKey && !number && (event.code.startsWith('Key') || keyForCode(event.code) !== undefined)) setTimeout(() => missedNote(event));
            return;
        }
        const rows = useCoreKeys.getState().rows.get(node) ?? '';
        const asRows = rows !== '';
        const drums = useCoreKeys.getState().drums.has(node);
        // The rows have a pedal on the card; else Space is the transport's.
        if (asRows && event.code === 'Space' && !event.shiftKey) {
            take();
            if (!event.repeat) pressPedal(node);
            return;
        }
        // The numbers that are not notes: 1 is mode 1 again; 4 and 8 lie
        // between black keys, so a slip there changes nothing. Played as
        // rows, no number is a note, and each picks its mode, as it did.
        if (number && (asRows || drums || keyForCode(event.code) === undefined)) {
            take();
            if ((asRows || drums || number[1] === '1') && !event.repeat) setKeysMode(Number(number[1]));
            return;
        }
        if (!drums && (event.code === 'Minus' || event.code === 'Equal')) {
            const octave = Math.max(-3, Math.min(3, useCoreKeys.getState().octave + (event.code === 'Equal' ? 1 : -1)));
            useCoreKeys.setState({ octave });
            event.preventDefault();
            event.stopImmediatePropagation();
            return;
        }
        const played = playedBy(event.code);
        if (!played || event.shiftKey) return;
        // Taken from everything else on the page: a played Z is not a shortcut.
        event.preventDefault();
        event.stopImmediatePropagation();
        if (event.repeat || held.has(event.code)) return;
        // A drum another finger still holds is hit again.
        if (drums) releaseKey(node, played.key, played.row);
        held.set(event.code, { node, ...played });
        pressKey(node, played.key, velocity(), played.row);
    };
    const up = (event: KeyboardEvent) => {
        if (event.code === 'Space' && pedalHeldBy.has('keys')) {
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
    let last = modeNode();
    useCoreKeys.setState({ played: last });
    const follow = () => {
        const now = modeNode();
        if (now === last) return;
        last = now;
        // The notes only: a key still down began as one, so its repeats must not reach the canvas.
        releaseAll();
        useCoreKeys.setState({ played: now });
    };
    const offModes = useCoreKeys.subscribe(follow);
    const offMode = useAudioStore.subscribe((state, before) => {
        if (state.currentMode !== before.currentMode) follow();
    });
    return () => {
        letGo();
        offModes();
        offMode();
        window.removeEventListener('keydown', down, true);
        window.removeEventListener('keyup', up, true);
        window.removeEventListener('blur', letGo);
        window.removeEventListener('pagehide', letGo);
        document.removeEventListener('visibilitychange', hidden);
        if (target === session) target = null;
        useCoreKeys.setState(NOTHING);
        useAudioStore.getState().setCurrentMode(1);
    };
}
