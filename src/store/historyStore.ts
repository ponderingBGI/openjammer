import { create } from 'zustand';
import type { Verb } from '../song/verbs';
import type { Arrangement } from '../song/types';
import type { LibraryVerb } from './libraryVerbs';
import { useEditingContextStore, type ObjectSelection } from './editingContextStore';
import { useClipboardStore } from './clipboardStore';
import type { EditingSurfaceId as SurfaceId } from './uiViewStore';

export type HistoryScope = 'graph' | 'arrangement' | 'mixed';

/**
 * The transport state a document swap resets, and therefore the state a swap
 * has to carry if it is to be reversible.
 *
 * `setArrangement` hard-resets the loop arm (`arrangementStore`'s `loopOn` /
 * `loopEnabled`) because a new song's loop location has nothing to do with the
 * old one's. That is right for opening a document and wrong for replaying one:
 * without this, a redone beat rig played its bar once instead of looping, and
 * an undo left the player's own loop switch off. `loopEnabled` is the player's
 * arm; `loopOn` is the engine's echo of a loop actually running.
 */
export type TransportSnapshot = { loopEnabled: boolean; loopOn: boolean };

/**
 * Replace the WHOLE authoring document in one step.
 *
 * `Verb` edits an Arrangement that already exists; this one crosses the
 * null→song and song→null boundary a `Verb` cannot express, so it carries a
 * SNAPSHOT rather than a delta. It exists for exactly one thing: an atomic
 * graph+arrangement operation — installing a preset rig — where the Song and
 * the patch have to be one entry, one `Ctrl+Z` (see
 * `arrangementStore.setArrangement`'s `history` option). Ordinary
 * timeline editing must keep using `Verb`s: they are what the agent emits, what
 * collaboration ships, and what stays small.
 *
 * The snapshot is the document AND the loop arm that goes with it, so redo
 * reproduces the do (an armed rig comes back armed) and undo puts the switch
 * back where the player had it.
 */
export type DocumentVerb = { kind: 'setArrangement'; arrangement: Arrangement | null; transport: TransportSnapshot };

/**
 * An edit of a patch served by the new core (`src/core`), as the core's own op
 * lines: the ops that were asked for, or the `undo` lines the engine answered
 * with. Applying one asks the engine again; it is never applied locally, so
 * undo is the engine's undo (see `core/coreGraph.ts`).
 */
export interface CoreVerb {
    lines: string[];
}

/**
 * Layers of a looper that come back or are taken away. Their sound is the
 * engine's and stays there; `take` tells one recording from the next in the
 * same place (see `core/looperTakes.ts`, which plays these).
 */
export interface LooperVerb {
    node: string;
    back: { layer: number; take: number }[];
    drop: { layer: number; take: number }[];
}

/** What was played and dropped, or has it back: phrases of the ink, by their numbers (`src/song/hands.ts` plays these). */
export interface InkVerb {
    ids: number[];
    wiped: boolean;
}

export type EditVerb =
    | { domain: 'ink'; verb: InkVerb }
    | { domain: 'core'; verb: CoreVerb }
    | { domain: 'looper'; verb: LooperVerb }
    | { domain: 'arrangement'; verb: Verb }
    | { domain: 'document'; verb: DocumentVerb }
    /**
     * The project library's player-owned state — rename, trash/restore, tagging.
     * A domain rather than a history of its own: it rides the same `record` /
     * `undo` / `begin`+`commit` machinery as the others, so a transaction that
     * touches the song AND the library is still one entry and one `Ctrl+Z`
     * (see `libraryVerbs.ts`, which owns the verb, the driver and the two
     * opt-in recorders). Metadata and references only — never audio.
     */
    | { domain: 'library'; verb: LibraryVerb };

export interface HistoryEntry {
    verbs: EditVerb[];
    inverse: EditVerb[];
    label: string;
    scope: HistoryScope;
    /** What was chosen on the timeline before the edit. It comes back with the song. */
    chose?: ObjectSelection;
}

type Driver = (verbs: readonly EditVerb[]) => void;
const drivers = new Set<Driver>();
let applyingHistory = false;

export function registerHistoryDriver(driver: Driver): () => void {
    drivers.add(driver);
    return () => drivers.delete(driver);
}

/**
 * Apply an entry's verbs by handing the WHOLE list to every driver; each filters
 * to its own domain.
 *
 * The consequence, said out loud because it is a trap and not a design: **apply
 * order is per-DRIVER, not per-verb.** A `library` verb sequenced AFTER a `document`
 * verb in the same entry may still be applied BEFORE it, because `libraryVerbs` runs
 * as one unit at whatever position the insertion-ordered `drivers` Set gives it.
 * `arrangementStore` goes to real trouble to preserve relative order between
 * `document` and `arrangement` verbs — but that is ordering WITHIN one driver, and
 * it does not and cannot generalise across them.
 *
 * Harmless today: the domains are disjoint, so no verb depends on another
 * domain's having been applied first. It stops being harmless the moment one does
 * — e.g. a library verb that reads a document field the same entry swapped. If you
 * need that, the fix is to sequence at the ENTRY level (two entries, or an
 * explicit ordered pass), not to hope the `drivers` Set is in the right order.
 */
function dispatch(verbs: readonly EditVerb[]): void {
    applyingHistory = true;
    try {
        for (const driver of drivers) driver(verbs);
    } finally {
        applyingHistory = false;
    }
}

export function isApplyingHistory(): boolean {
    return applyingHistory;
}

interface OpenTransaction extends HistoryEntry {
    depth: number;
    inverseChunks: EditVerb[][];
}

function flattenInverse(chunks: readonly EditVerb[][]): EditVerb[] {
    let total = 0;
    for (let i = 0; i < chunks.length; i++) total += chunks[i]!.length;
    const out = new Array<EditVerb>(total);
    let at = 0;
    for (let i = chunks.length - 1; i >= 0; i--) {
        const chunk = chunks[i]!;
        for (let j = 0; j < chunk.length; j++) out[at++] = chunk[j]!;
    }
    return out;
}

interface HistoryState {
    entries: HistoryEntry[];
    cursor: number;
    cleanCursor: number;
    open: OpenTransaction | null;
    begin: (label: string, scope?: HistoryScope) => void;
    record: (verbs: EditVerb[], inverse: EditVerb[], label?: string, scope?: HistoryScope) => void;
    commit: () => void;
    /** Take the newest step out, for one that has more in it to take its place. False when it is not the newest any more. */
    takeOut: (entry: HistoryEntry) => boolean;
    abort: () => void;
    undo: () => void;
    redo: () => void;
    clear: () => void;
    markClean: () => void;
    canUndo: () => boolean;
    canRedo: () => boolean;
}

const mergeScope = (a: HistoryScope, b: HistoryScope): HistoryScope => a === b ? a : 'mixed';
/** What was chosen when an entry was undone, for its redo. Beside the entry: others know an entry by its identity. */
const choseAfter = new WeakMap<HistoryEntry, ObjectSelection>();
/** What an entry is a part of, when several are one thing the person asked for. Beside the entry too. */
const deeds = new WeakMap<HistoryEntry, object>();
/** Make `entries` parts of one `deed`: those that lie next to each other are undone and redone together. */
export function partsOfDeed(entries: readonly HistoryEntry[], deed: object): void {
    for (const entry of entries) deeds.set(entry, deed);
}
/** The deeds that were taken back. */
const undone = new WeakSet<object>();
export const wasUndone = (deed: object): boolean => undone.has(deed);
function tookBack(entry: HistoryEntry, back: boolean): void {
    const deed = deeds.get(entry);
    if (deed) undone[back ? 'add' : 'delete'](deed);
}
export const sameDeed = (a: HistoryEntry | undefined, b: HistoryEntry | undefined): boolean => Boolean(a && b && deeds.has(a) && deeds.get(a) === deeds.get(b));
const chosen = (scope: HistoryScope): ObjectSelection | undefined => scope === 'graph' ? undefined : useEditingContextStore.getState().viewports.arrangement.selection;
const choose = (selection: ObjectSelection | undefined): void => { if (selection) useEditingContextStore.getState().putSelection('arrangement', selection); };
const selectionSurface = (scope: HistoryScope): SurfaceId => scope === 'graph' ? 'canvas' : 'arrangement';

export const useHistoryStore = create<HistoryState>((set, get) => ({
    entries: [],
    cursor: 0,
    cleanCursor: 0,
    open: null,
    begin: (label, scope = 'mixed') => set((state) => state.open
        ? { open: { ...state.open, depth: state.open.depth + 1, scope: mergeScope(state.open.scope, scope) } }
        : { open: { verbs: [], inverse: [], inverseChunks: [], label, scope, depth: 1, chose: chosen(scope) } }),
    record: (verbs, inverse, label = 'Edit', scope = 'mixed') => {
        if (!verbs.length) return;
        const open = get().open;
        if (open) {
            for (let i = 0; i < verbs.length; i++) open.verbs.push(verbs[i]!);
            if (inverse.length) open.inverseChunks.push(inverse);
            const nextScope = mergeScope(open.scope, scope);
            if (nextScope !== open.scope) set({ open: { ...open, scope: nextScope } });
            return;
        }
        const state = get();
        const entry: HistoryEntry = { verbs, inverse, label, scope, chose: chosen(scope) };
        set({ entries: [...state.entries.slice(0, state.cursor), entry], cursor: state.cursor + 1 });
        useEditingContextStore.getState().beginSelectionOpHistory(selectionSurface(scope));
    },
    commit: () => {
        const open = get().open;
        if (!open) return;
        if (open.depth > 1) {
            set({ open: { ...open, depth: open.depth - 1 } });
            return;
        }
        set({ open: null });
        if (!open.verbs.length) return;
        const state = get();
        const entry: HistoryEntry = { verbs: open.verbs, inverse: flattenInverse(open.inverseChunks), label: open.label, scope: open.scope, chose: open.chose };
        set({ entries: [...state.entries.slice(0, state.cursor), entry], cursor: state.cursor + 1 });
        useEditingContextStore.getState().beginSelectionOpHistory(selectionSurface(open.scope));
    },
    takeOut: (entry) => {
        const { entries, cursor, cleanCursor, open } = get();
        if (open || cursor !== entries.length || entries[cursor - 1] !== entry) return false;
        set({ entries: entries.slice(0, -1), cursor: cursor - 1, ...(cleanCursor === cursor && { cleanCursor: -1 }) });
        return true;
    },
    abort: () => {
        const open = get().open;
        if (!open) return;
        set({ open: null });
        if (open.inverseChunks.length) dispatch(flattenInverse(open.inverseChunks));
    },
    undo: () => {
        const state = get();
        if (state.open || state.cursor === 0) return;
        const entry = state.entries[state.cursor - 1]!;
        const now = chosen(entry.scope);
        if (now) choseAfter.set(entry, now);
        dispatch(entry.inverse);
        tookBack(entry, true);
        set({ cursor: state.cursor - 1 });
        choose(entry.chose);
        useEditingContextStore.getState().beginSelectionOpHistory(selectionSurface(entry.scope));
        useClipboardStore.getState().resetPasteContext();
    },
    redo: () => {
        const state = get();
        if (state.open || state.cursor >= state.entries.length) return;
        const entry = state.entries[state.cursor]!;
        dispatch(entry.verbs);
        tookBack(entry, false);
        set({ cursor: state.cursor + 1 });
        choose(choseAfter.get(entry));
        useEditingContextStore.getState().beginSelectionOpHistory(selectionSurface(entry.scope));
        useClipboardStore.getState().resetPasteContext();
    },
    clear: () => set({ entries: [], cursor: 0, cleanCursor: 0, open: null }),
    markClean: () => set({ cleanCursor: get().cursor }),
    canUndo: () => get().cursor > 0,
    canRedo: () => get().cursor < get().entries.length,
}));
