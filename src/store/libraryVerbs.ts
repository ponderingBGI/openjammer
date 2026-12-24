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
 *     sample (name, tags, duration) — its bytes are the engine's, and those of
 *     a folder's sound (`folderStore`) are on the disk. So a patch
 *     carries references, and undoing "trash a file" restores the reference, not
 *     a copy of the audio.
 *  2. **Opt-in, never a blanket wrapper.** `libraryStore` is written to by
 *     `syncCoreLibrary` as well as by players. A diff of every
 *     write would push undo entries for the engine's list. So a
 *     caller opts in per gesture with {@link recordLibraryEdit}, and
 *     everything else stays out of history.
 */

import { useFolderStore, type Folder, type Said } from './folderStore';
import { useLibraryStore, type LibraryItem } from './libraryStore';
import { useListStore, type KeptList } from './listStore';
import { isApplyingHistory, registerHistoryDriver, useHistoryStore, type EditVerb, type HistoryScope } from './historyStore';

/**
 * A reversible delta over the library's *player-owned* state: an item id to
 * its whole record, or to `null` for "this item is not there", the same for
 * what is said of a folder's sound and for a list of songs, and a folder that came or went. Whole
 * records rather than field patches because the inverse then needs no schema
 * knowledge.
 */
export type LibraryVerb = {
    kind: 'patchLibrary';
    items: Record<string, LibraryItem | null>;
    said: Record<string, Said | null>;
    folders: Record<string, Folder>;
    lists: Record<string, KeptList | null>;
};

type Records<T> = Readonly<Record<string, T>>;
interface Library {
    items: Records<LibraryItem>;
    said: Records<Said>;
    folders: Records<Folder>;
    lists: Records<KeptList>;
}
const library = (): Library => ({ items: useLibraryStore.getState().items, said: useFolderStore.getState().said, folders: useFolderStore.getState().folders, lists: useListStore.getState().lists });

const same = (a: unknown, b: unknown) => a === b || JSON.stringify(a) === JSON.stringify(b);

function patched<T>(records: Records<T>, patch: Records<T | null>): Record<string, T> {
    const next = { ...records };
    for (const [id, record] of Object.entries(patch)) {
        if (record === null) delete next[id];
        else next[id] = record;
    }
    return next;
}

/** Apply a patch. The driver at the bottom of this file is its ONLY caller, so
 *  it stays module-private: a UI edit goes through {@link recordLibraryEdit},
 *  which is what puts the step on the stack in the first place. */
function applyLibraryVerb(verb: LibraryVerb): void {
    const now = library();
    const { items, said, folders, lists } = verb;
    const some = (records: object) => Object.keys(records).length > 0;
    if (some(items)) useLibraryStore.setState({ items: patched(now.items, items) });
    // Only what the step is about: each is written to the browser's storage as it changes.
    if (some(said)) useFolderStore.setState({ said: patched(now.said, said) });
    if (some(folders)) useFolderStore.setState({ folders: patched(now.folders, folders) });
    if (some(lists)) useListStore.setState({ lists: patched(now.lists, lists) });
}

/** What differs between two sets of records, each way. */
function diff<T>(before: Records<T>, after: Records<T>): [forward: Record<string, T | null>, inverse: Record<string, T | null>] {
    const ids = [...new Set([...Object.keys(before), ...Object.keys(after)])].filter((id) => !same(before[id], after[id]));
    const of = (records: Records<T>) => Object.fromEntries(ids.map((id) => [id, records[id] ?? null]));
    return [of(after), of(before)];
}

/** The folders that came or went. What a look through one found meanwhile is no edit. */
function diffFolders(before: Records<Folder>, after: Records<Folder>): [forward: Record<string, Folder>, inverse: Record<string, Folder>] {
    const ids = Object.keys(after).filter((id) => (before[id]?.off ?? !before[id]) !== (after[id]!.off ?? false));
    return [
        Object.fromEntries(ids.map((id) => [id, after[id]!])),
        Object.fromEntries(ids.map((id) => [id, before[id] ?? { ...after[id]!, sounds: [], off: true as const }])),
    ];
}

/** The reversible pair for a change that already happened. `null` when nothing
 *  the player owns actually moved. */
function diffLibrary(before: Library, after: Library): { forward: LibraryVerb; inverse: LibraryVerb } | null {
    const [items, wereItems] = diff(before.items, after.items);
    const [said, wasSaid] = diff(before.said, after.said);
    const [folders, wereFolders] = diffFolders(before.folders, after.folders);
    const [lists, wereLists] = diff(before.lists, after.lists);
    if (![items, said, folders, lists].some((records) => Object.keys(records).length)) return null;
    return { forward: { kind: 'patchLibrary', items, said, folders, lists }, inverse: { kind: 'patchLibrary', items: wereItems, said: wasSaid, folders: wereFolders, lists: wereLists } };
}

function finish(before: Library, label: string, scope: HistoryScope): void {
    // The same guard `arrangementStore` opens its recorder with. Replaying history must never record history. No call site can reach
    // it that way today — every one is a DOM handler, and the driver writes
    // through `setState` rather than through a recorder — but this is the line
    // that keeps that true when a future caller runs inside an effect.
    if (isApplyingHistory()) return;
    const delta = diffLibrary(before, library());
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
    const before = library();
    mutate();
    finish(before, label, scope);
}

registerHistoryDriver((verbs) => {
    for (const item of verbs) {
        if (item.domain === 'library') applyLibraryVerb(item.verb);
    }
});
