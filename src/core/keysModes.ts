/**
 * Keyboard modes on the core: the number keys `1` to `9`, as in the old app
 * (`audioStore.currentMode`). In `1` the keys of the computer are shortcuts
 * and play nothing. `2` to `9` each switch one `keys.in` on, wherever the eyes
 * are.
 *
 * The old law holds: a number under a player's hands does not move.
 *
 *  1. A `keys.in` is given its number once, when it comes into the patch (an
 *     add or a paste): the lowest one in 2 to 9 no other `keys.in` holds, kept
 *     as `key` in its place in the layout, so it goes into the file, into
 *     undo, and to everyone the patch is shared with.
 *  2. Nothing renumbers it. A number freed by a node that goes is taken by
 *     the next new one.
 *  3. Where two places keep the same number, the node first in the patch keeps
 *     it. A node with no number kept (a patch written by hand, an old import)
 *     is given the lowest free one as it is drawn, and it is written the
 *     first time its place is.
 *
 * One inside a group has a number too, the one it had before it was grouped
 * where no other took it: those of the top level come first. Pure: no store,
 * no session.
 */

import { PADS } from './kindPorts';

/** The kind a number key plays. */
export const KEYS_KIND = 'keys.in';
export const FIRST_KEYS_MODE = 2;
export const LAST_KEYS_MODE = 9;

interface Doc {
    nodes: ReadonlyMap<string, { kind: string; sets: ReadonlyMap<string, string> }>;
}

/** What the numbers are read from: a level's patch and its layout. */
export interface KeysModel {
    patch: Doc;
    layout: Doc;
}

/**
 * The lowest number 2 to 9 not in `claimed`. With all eight taken a ninth
 * keyboard shares the first, the predictable answer.
 */
export function lowestFreeMode(claimed: ReadonlySet<number>): number {
    for (let n = FIRST_KEYS_MODE; n <= LAST_KEYS_MODE; n++) if (!claimed.has(n)) return n;
    return FIRST_KEYS_MODE;
}

/** The number a node's place keeps, if it keeps one. */
export function keptMode(model: KeysModel, id: string): number | undefined {
    const place = model.layout.nodes.get(id);
    if (place?.kind !== 'place') return undefined;
    const n = Number(place.sets.get('key'));
    return Number.isInteger(n) && n >= FIRST_KEYS_MODE && n <= LAST_KEYS_MODE ? n : undefined;
}

/** A `keys.in` inside a group: its id as the engine runs it (`group/keys`), and the number its place there keeps. */
export interface InsideKeys {
    id: string;
    kept: number | undefined;
}

/** The number of every `keys.in`, by node, as the law above gives them. */
export function keysModes(model: KeysModel, inside: readonly InsideKeys[] = []): Map<string, number> {
    const modes = new Map<string, number>();
    const claimed = new Set<number>();
    const number = (keyboards: readonly InsideKeys[]) => {
        for (const { id, kept } of keyboards) {
            if (kept === undefined || claimed.has(kept)) continue;
            claimed.add(kept);
            modes.set(id, kept);
        }
        for (const { id } of keyboards) {
            if (modes.has(id)) continue;
            const next = lowestFreeMode(claimed);
            claimed.add(next);
            modes.set(id, next);
        }
    };
    number([...model.patch.nodes].flatMap(([id, node]) => (node.kind === KEYS_KIND ? [{ id, kept: keptMode(model, id) }] : [])));
    number(inside);
    return modes;
}

/** The number a new `keys.in` is given, past the numbers in `also` (others added in the same edit). */
export function newKeysMode(model: KeysModel, also: Iterable<number> = []): number {
    return lowestFreeMode(new Set([...keysModes(model).values(), ...also]));
}

/** The `keys.in` a mode plays: the first that holds the number, or null. */
export function nodeOfMode(modes: ReadonlyMap<string, number>, mode: number): string | null {
    for (const [id, n] of modes) if (n === mode) return id;
    return null;
}

/**
 * The number to write into a node's place: that of a `keys.in` whose place
 * does not keep the number it is shown under (none yet, or one an earlier
 * node holds), so that the number stays when it is next written.
 */
export function unkeptMode(model: KeysModel, id: string, modes: ReadonlyMap<string, number> = keysModes(model)): number | undefined {
    const n = modes.get(id);
    return n !== undefined && keptMode(model, id) !== n ? n : undefined;
}

/** The outputs of a `keys.in` that give one row of the computer's keyboard each. */
export const ROW_OUTPUTS: readonly string[] = ['row1', 'row2', 'row3'];
/** All a keyboard plays by, that of the computer or a device: with no cable in any of them nobody hears it. */
export const NOTE_OUTPUTS: readonly string[] = ['notes', PADS, ...ROW_OUTPUTS];

/**
 * A key held on a row of the computer's keyboard (1 to 3) or on none (0), as
 * one number, `row * 128 + key`: a pitch two rows hold is two holds, as the
 * engine keeps them (`oj-notes`).
 */
export function holdOf(key: number, row = 0): number {
    return row * 128 + key;
}

/** The key of a hold. */
export function keyOfHold(hold: number): number {
    return hold % 128;
}

/** The row of a hold, 0 for none. */
export function rowOfHold(hold: number): number {
    return Math.floor(hold / 128);
}

/**
 * The holds of a node after a note, as the engine lets keys go: a key-up for
 * a row lets go of that row's hold alone, one for none of the key on every
 * row, and letting go of all of everything.
 */
export function nextHolds(holds: readonly number[], what: 'on' | 'off' | 'all', key?: number, row = 0): readonly number[] {
    if (what === 'all') return holds.length ? [] : holds;
    if (key === undefined) return holds;
    const hold = holdOf(key, row);
    if (what === 'on') return holds.includes(hold) ? holds : [...holds, hold];
    const kept = holds.filter((h) => (row ? h !== hold : keyOfHold(h) !== key));
    return kept.length === holds.length ? holds : kept;
}

/** The keys of some holds, each once, in the order they were first held. */
export function keysOfHolds(holds: readonly number[]): number[] {
    return [...new Set(holds.map(keyOfHold))];
}

/** A level of the patch: its wires and layout, and the kind made of a patch it is inside (null at the root). */
interface RowsLevel {
    kind: string | null;
    model: {
        patch: { wires: ReadonlyMap<string, string> };
        layout: Doc;
        kinds: ReadonlyMap<string, { out: readonly { inside?: readonly string[] }[] }>;
    };
}

const ROWS = ['1', '2', '3'];

/**
 * The rows of the computer's keyboard that sound on a `keys.in`, `'13'` for
 * the first and the third, or `''` where it is played as a piano over all of
 * them (`coreKeys.ts`). They are the ones chosen on its card, kept as `rows`
 * in its place; else the ones wired, inside a group one that leads out of it
 * too; and all three where something reads `notes` beside them.
 */
export function rowsOf(level: RowsLevel, id: string): string {
    const place = level.model.layout.nodes.get(id);
    const kept = place?.kind === 'place' ? place.sets.get('rows') ?? '' : '';
    const chosen = ROWS.filter((row) => kept.includes(row)).join('');
    if (chosen) return chosen;
    const outs = level.kind === null ? [] : level.model.kinds.get(level.kind)?.out ?? [];
    const read = new Set([...level.model.patch.wires.values(), ...outs.flatMap((port) => port.inside ?? [])]);
    const wired = ROWS.filter((row) => read.has(`${id}.row${row}`)).join('');
    return wired && read.has(`${id}.notes`) ? ROWS.join('') : wired;
}

/** `rows` with one of them put in or taken out: what its place keeps, 0 for none. */
export function rowsWith(rows: string, row: number): number {
    return Number(ROWS.filter((one) => rows.includes(one) !== (one === String(row))).join('') || 0);
}
