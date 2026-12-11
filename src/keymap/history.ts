/**
 * Undo and redo of the patch's history: one handler for every surface that
 * edits the patch (the canvas, Studio), so `Ctrl`/`Cmd+Z` means the same
 * step back wherever it is pressed. Undo and redo are edits, never a press:
 * a generator waits for Make after them as after any edit.
 *
 * A text field keeps its own undo: the arbiter never hands a key typed there
 * to a surface (`isEditableTarget`).
 */

import { useGraphStore } from '../store/graphStore';
import type { BindingEntry } from './types';

/** The history verbs, in the keymap's names. */
export const HISTORY_ACTIONS = ['edit.undo', 'edit.redo'] as const;

/**
 * Run `edit.undo` or `edit.redo` for a keystroke. Only a chord with
 * `Ctrl`/`Cmd` is history, unless `bare` (the canvas's config mode, where a
 * rebinding onto a bare key is safe). Returns whether it ran.
 */
export function runHistory(actionId: string, event: KeyboardEvent, bare = false): boolean {
    if (actionId !== 'edit.undo' && actionId !== 'edit.redo') return false;
    if (!(event.ctrlKey || event.metaKey || bare)) return false;
    event.preventDefault();
    const graph = useGraphStore.getState();
    if (actionId === 'edit.undo') graph.undo();
    else graph.redo();
    return true;
}

/** The history verbs as entries of a surface's binding set. */
export const HISTORY_ENTRIES: readonly BindingEntry[] = HISTORY_ACTIONS.map((actionId) => ({
    actionId,
    run: (event: KeyboardEvent) => runHistory(actionId, event),
}));
