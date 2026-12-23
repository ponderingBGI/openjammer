/**
 * Keyboard modes on the core: the number keys `1` to `9`, as in the old app
 * (`store/keyboardModes.ts`, `audioStore.currentMode`). `1` is no mode: the
 * keys of the computer play the `keys.in` that is chosen, or the one `Play`
 * was pressed on. `2` to `9` each put the hands on one `keys.in`, wherever
 * the eyes are.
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
 * Only the nodes of the top level have numbers: one inside a group is played
 * by choosing it or its group, or by being the only one there is
 * (`coreKeys.playedNode`). Pure: no store, no session.
 */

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

/**
 * The number of every `keys.in`, by node, as the law above gives them. Where a
 * device took the keyboard's seat (`deviceEdits.ts`) and there is no `keys.in`,
 * the computer's keys still play: then a `midi.in` is the keyboard.
 */
export function keysModes(model: KeysModel): Map<string, number> {
    const of = (kind: string) => [...model.patch.nodes].filter(([, node]) => node.kind === kind).map(([id]) => id);
    const keyboards = of(KEYS_KIND);
    const ids = keyboards.length ? keyboards : of('midi.in');
    const modes = new Map<string, number>();
    const claimed = new Set<number>();
    for (const id of ids) {
        const kept = keptMode(model, id);
        if (kept === undefined || claimed.has(kept)) continue;
        claimed.add(kept);
        modes.set(id, kept);
    }
    for (const id of ids) {
        if (modes.has(id)) continue;
        const next = lowestFreeMode(claimed);
        claimed.add(next);
        modes.set(id, next);
    }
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

/** The wires of a patch, by the input they reach: what {@link playsRows} reads. */
export interface RowsModel {
    patch: { wires: ReadonlyMap<string, string> };
}

/**
 * Whether the computer's keys play a `keys.in` as the old keyboard's three
 * rows: when a wire reads one of its row outputs (`coreKeys.ts`).
 */
export function playsRows(model: RowsModel, id: string): boolean {
    return readsRow(model.patch.wires.values(), id);
}

/** A level of the patch for {@link playsRowsAt}: its wires, and the kind made of a patch it is inside (null at the root). */
export interface RowsLevel {
    kind: string | null;
    model: RowsModel & { kinds: ReadonlyMap<string, { out: readonly { inside?: readonly string[] }[] }> };
}

/**
 * {@link playsRows} for a `keys.in` at a level: inside a group, a row that
 * leads out to one of the group's outputs is wired too, as its face shows it.
 */
export function playsRowsAt(level: RowsLevel, id: string): boolean {
    const outs = level.kind === null ? [] : level.model.kinds.get(level.kind)?.out ?? [];
    return playsRows(level.model, id) || readsRow(outs.flatMap((port) => port.inside ?? []), id);
}

/** Whether one of these outputs (`node.output`) is a row output of the node `id`. */
function readsRow(outputs: Iterable<string>, id: string): boolean {
    for (const from of outputs) {
        const dot = from.lastIndexOf('.');
        if (from.slice(0, dot) === id && ROW_OUTPUTS.includes(from.slice(dot + 1))) return true;
    }
    return false;
}
