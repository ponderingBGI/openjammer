/**
 * The keys a node sounds, for the faces that draw a keyboard: those this page
 * holds down on it (`coreKeys`) and those others play on it (`played` lines,
 * `coreLiveStore`), and the node whose notes an instrument hears.
 */

import { useMemo } from 'react';
import { useCoreKeys } from './coreKeys';
import { splitStoreId } from './coreGroups';
import { useCoreLive } from './coreLiveStore';

const EMPTY: readonly number[] = [];

/** The keys a node sounds: this page's and everyone else's. */
export function useHeld(node: string): ReadonlySet<number> {
    const mine = useCoreKeys((state) => state.down[node] ?? EMPTY);
    const others = useCoreLive((state) => state.heldByOthers[node] ?? EMPTY);
    return useMemo(() => new Set([...mine, ...others]), [mine, others]);
}

/**
 * The node whose notes come into an instrument's `notes`, as a store id, or
 * `null`: read off the node's own driven map (`coreDriven`, the wires into it
 * in its own scope), so a node inside a group names a source in that group.
 */
export function notesSourceOf(node: string, driven: unknown): string | null {
    const from = driven && typeof driven === 'object' ? (driven as Record<string, unknown>).notes : undefined;
    if (typeof from !== 'string' || !from.includes('.')) return null;
    const source = from.slice(0, from.lastIndexOf('.'));
    const { holder } = splitStoreId(node);
    return holder === null ? source : `${holder}/${source}`;
}
