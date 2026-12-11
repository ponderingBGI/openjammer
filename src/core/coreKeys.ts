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
 * - **Nothing is left sounding.** Every key this page holds is let go when the
 *   page loses the keyboard, is hidden or closed, or stops playing that node.
 *   (The engine lets a closed page's keys go too.)
 * - **Not edits.** A note is not an op: not written, not in undo.
 */

import { create } from 'zustand';
import type { CoreSession } from './CoreSession';
import { midiLine, noteLine } from './coreLive';
import { getBindingSets } from '../keymap/registry';
import { useAudioStore } from '../store/audioStore';
import { FIRST_KEYS_MODE, LAST_KEYS_MODE, nodeOfMode } from './keysModes';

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

/** The letter a physical key shows, for the hint on a piano key. */
export function labelForKey(key: number, octave: number): string | undefined {
    const at = key - 12 * octave;
    const code = at >= 60 && at - 60 < UPPER.length ? UPPER[at - 60] : at >= 48 && at - 48 < LOWER.length ? LOWER[at - 48] : undefined;
    if (!code) return undefined;
    const names: Record<string, string> = { Comma: ',', Period: '.', Semicolon: ';', Slash: '/', BracketLeft: '[' };
    return names[code] ?? code.replace(/^Key|^Digit/, '');
}

export interface CoreKeysState {
    /** The node `Play` was pressed on, or `null`. */
    playing: string | null;
    /** Octave shift, -3 to 3. */
    octave: number;
    /** Keys this page holds down, by node. */
    down: Readonly<Record<string, readonly number[]>>;
    /** The MIDI devices passed on, by node. */
    midi: Readonly<Record<string, readonly string[]>>;
    /** Why Web MIDI could not be used, by node. */
    midiProblem: Readonly<Record<string, string>>;
    /** The number key of each `keys.in` of the top level (`keysModes.ts`). */
    modes: ReadonlyMap<string, number>;
}

const NO_MODES: ReadonlyMap<string, number> = new Map();

export const useCoreKeys = create<CoreKeysState>(() => ({ playing: null, octave: 0, down: {}, midi: {}, midiProblem: {}, modes: NO_MODES }));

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

function setDown(node: string, keys: readonly number[]): void {
    const down = { ...useCoreKeys.getState().down };
    if (keys.length) down[node] = keys;
    else delete down[node];
    useCoreKeys.setState({ down });
}

/** Press a key on a node. A key already down is not pressed again. */
export function pressKey(node: string, key: number, velocity = KEY_VELOCITY): void {
    if (!target || key < 0 || key > 127) return;
    const keys = useCoreKeys.getState().down[node] ?? [];
    if (keys.includes(key)) return;
    setDown(node, [...keys, key]);
    void target.note(noteLine(node, { what: 'on', key, velocity }));
}

/** Let a key go. */
export function releaseKey(node: string, key: number): void {
    const keys = useCoreKeys.getState().down[node] ?? [];
    if (!keys.includes(key)) return;
    setDown(node, keys.filter((k) => k !== key));
    void target?.note(noteLine(node, { what: 'off', key }));
}

/** Let every key this page holds go: on blur, hide, close, and when playing stops. */
export function releaseAll(): void {
    const down = useCoreKeys.getState().down;
    useCoreKeys.setState({ down: {} });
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

/** The node the keys of the computer play now: `Play`'s, the mode's, or the `keys.in` chosen alone in mode 1. */
export function playedNode(selected: ReadonlySet<string>, kindOf: (id: string) => string | undefined): string | null {
    const playing = useCoreKeys.getState().playing;
    if (playing && kindOf(playing) && PLAYABLE_KINDS.has(kindOf(playing)!)) return playing;
    const moded = modeNode();
    if (moded && kindOf(moded) === 'keys.in') return moded;
    // A number no keyboard holds plays nothing, as in the old app: press 1.
    if (currentKeysMode() !== 1) return null;
    if (selected.size !== 1) return null;
    const [only] = selected;
    return only && kindOf(only) === 'keys.in' ? only : null;
}

/**
 * Whether a key is someone else's: typed into a field, or meant for a
 * chooser that has focus (a device list's typeahead, a menu's rows).
 */
function typing(event: KeyboardEvent): boolean {
    const element = event.target as HTMLElement | null;
    if (!element || typeof element.closest !== 'function') return false;
    return Boolean(element.closest('input, textarea, select, [contenteditable=""], [contenteditable="true"], [role="dialog"], [role="combobox"], [role="listbox"], [role="menu"]'));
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
 * pressed (Settings, Audio: Key velocity). Returns the function that lets go.
 */
export function installCoreKeys(
    session: CoreSession,
    chosen: () => string | null,
    onChoiceChange: (listener: () => void) => () => void,
    velocity: () => number = () => KEY_VELOCITY,
): () => void {
    target = session;
    const held = new Map<string, { node: string; key: number }>();

    const down = (event: KeyboardEvent) => {
        // A key let go is always heard (`up`), so a note held before is never stuck.
        if (event.ctrlKey || event.metaKey || event.altKey || typing(event) || heldByModal()) return;
        const take = () => {
            event.preventDefault();
            event.stopImmediatePropagation();
        };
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
        if (!node) return;
        // The numbers that are not notes: 1 is mode 1 again; 4 and 8 lie
        // between black keys, so a slip there changes nothing.
        if (number && keyForCode(event.code) === undefined) {
            take();
            if (number[1] === '1' && !event.repeat) setKeysMode(1);
            return;
        }
        if (event.code === 'Minus' || event.code === 'Equal') {
            const octave = Math.max(-3, Math.min(3, useCoreKeys.getState().octave + (event.code === 'Equal' ? 1 : -1)));
            useCoreKeys.setState({ octave });
            event.preventDefault();
            event.stopImmediatePropagation();
            return;
        }
        const base = keyForCode(event.code);
        if (base === undefined || event.shiftKey) return;
        // Taken from everything else on the page: a played Z is not a shortcut.
        event.preventDefault();
        event.stopImmediatePropagation();
        if (event.repeat || held.has(event.code)) return;
        const key = base + 12 * useCoreKeys.getState().octave;
        held.set(event.code, { node, key });
        pressKey(node, key, velocity());
    };
    const up = (event: KeyboardEvent) => {
        const was = held.get(event.code);
        if (!was) return;
        held.delete(event.code);
        event.preventDefault();
        event.stopImmediatePropagation();
        releaseKey(was.node, was.key);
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
    const follow = () => {
        const now = chosen();
        if (now !== last) {
            last = now;
            letGo();
        }
    };
    const offChoice = onChoiceChange(follow);
    const offPlaying = useCoreKeys.subscribe(follow);
    // A number pressed when no node is played reaches the app's `mode.<n>` binding.
    const offMode = useAudioStore.subscribe((state, before) => {
        if (state.currentMode === before.currentMode) return;
        settleUnassigned();
        follow();
    });
    return () => {
        letGo();
        offChoice();
        offPlaying();
        offMode();
        for (const node of [...passing.keys()]) void toggleWebMidi(node);
        window.removeEventListener('keydown', down, true);
        window.removeEventListener('keyup', up, true);
        window.removeEventListener('blur', letGo);
        window.removeEventListener('pagehide', letGo);
        document.removeEventListener('visibilitychange', hidden);
        if (target === session) target = null;
        useCoreKeys.setState({ playing: null, octave: 0, down: {}, midi: {}, midiProblem: {}, modes: NO_MODES });
    };
}
