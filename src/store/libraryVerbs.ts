/**
 * The library's half of the undo seam: rename, trash, restore and tagging live
 * in `libraryStore`, not in the patch, and share the one history with it.
 *
 * One verb, applied by one registered `registerHistoryDriver` driver, recorded
 * through `useHistoryStore.record(forward, inverse, label)`, so `Ctrl+Z` takes
 * back a library edit in its turn between the edits of the patch and the song.
 *
 * Two properties this file exists to keep:
 *
 *  1. **Metadata only, never audio.** A `LibraryItem` is the record card for a
 *     sample (name, tags, duration) — its bytes are the engine's. So a patch
 *     carries references, and undoing "trash a file" restores the reference, not
 *     a copy of the audio.
 *  2. **Opt-in, never a blanket wrapper.** `libraryStore` is written to by
 *     `syncCoreLibrary` as well as by players. A diff of every
 *     write would push undo entries for the engine's list. So a
 *     caller opts in per gesture with {@link recordLibraryEdit}, and
 *     everything else stays out of history.
 */

import { useLibraryStore, type LibraryItem } from './libraryStore';
import { isApplyingHistory, registerHistoryDriver, useHistoryStore, type EditVerb, type HistoryScope } from './historyStore';

/**
 * A reversible delta over the library's *player-owned* state: an item id to
 * its whole record, or to `null` for "this item is not there". Whole records
 * rather than field patches because the inverse then needs no schema knowledge.
 */
export type LibraryVerb = {
    kind: 'patchLibrary';
    items: Record<string, LibraryItem | null>;
};

type Items = Record<string, LibraryItem>;

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/** Apply a patch. The driver at the bottom of this file is its ONLY caller, so
 *  it stays module-private: a UI edit goes through {@link recordLibraryEdit},
 *  which is what puts the step on the stack in the first place. */
function applyLibraryVerb(verb: LibraryVerb): void {
    const items = { ...useLibraryStore.getState().items };
    for (const [id, item] of Object.entries(verb.items)) {
        if (item === null) delete items[id];
        else items[id] = item;
    }
    useLibraryStore.setState({ items });
}

/** The reversible pair for a change that already happened. `null` when nothing
 *  the player owns actually moved. */
function diffLibrary(before: Items, after: Items): { forward: LibraryVerb; inverse: LibraryVerb } | null {
    const forward: LibraryVerb = { kind: 'patchLibrary', items: {} };
    const inverse: LibraryVerb = { kind: 'patchLibrary', items: {} };
    for (const id of new Set([...Object.keys(before), ...Object.keys(after)])) {
        const was = before[id] ?? null;
        const now = after[id] ?? null;
        if (same(was, now)) continue;
        forward.items[id] = now;
        inverse.items[id] = was;
    }
    return Object.keys(forward.items).length ? { forward, inverse } : null;
}

function finish(before: Items, label: string, scope: HistoryScope): void {
    // The same guard `arrangementStore` opens its recorder with. Replaying history must never record history. No call site can reach
    // it that way today — every one is a DOM handler, and the driver writes
    // through `setState` rather than through a recorder — but this is the line
    // that keeps that true when a future caller runs inside an effect.
    if (isApplyingHistory()) return;
    const delta = diffLibrary(before, useLibraryStore.getState().items);
    if (!delta) return;
    const forward: EditVerb = { domain: 'library', verb: delta.forward };
    const inverse: EditVerb = { domain: 'library', verb: delta.inverse };
    useHistoryStore.getState().record([forward], [inverse], label, scope);
}

/**
 * Run one player gesture against the library and put it on the undo stack as
 * ONE step.
 *
 * `scope` stays `'graph'` because the library lies on the canvas, so an undo should return the player's attention there.
 * Inside an open `historyStore.begin` it is part of that step.
 */
export function recordLibraryEdit(label: string, mutate: () => void, scope: HistoryScope = 'graph'): void {
    const before = useLibraryStore.getState().items;
    mutate();
    finish(before, label, scope);
}

registerHistoryDriver((verbs) => {
    for (const item of verbs) {
        if (item.domain === 'library') applyLibraryVerb(item.verb);
    }
});
