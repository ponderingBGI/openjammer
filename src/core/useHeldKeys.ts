/**
 * The keys a node sounds, for the faces that draw a keyboard: those this page
 * holds down on it (`coreKeys`) and those others play on it (`played` lines,
 * `coreLiveStore`), and the node whose notes an instrument hears.
 */

import { useMemo } from 'react';
import { useCoreKeys } from './coreKeys';
import { splitStoreId } from './coreGroups';
import { useCoreLive } from './coreLiveStore';
import { keyOfHold, rowOfHold } from './keysModes';

const EMPTY: readonly number[] = [];

/** The keys a node sounds: this page's and everyone else's. */
export function useHeld(node: string): ReadonlySet<number> {
    const mine = useCoreKeys((state) => state.down[node] ?? EMPTY);
    const others = useCoreLive((state) => state.heldByOthers[node] ?? EMPTY);
    return useMemo(() => new Set([...mine, ...others]), [mine, others]);
}

/** Whether keys are down on a keyboard that leads `nowhere`: only then does it say so, and only then is a card drawn anew for it. */
export function usePlayedForNobody(node: string, nowhere: boolean): boolean {
    const mine = useCoreKeys((state) => nowhere && Boolean(state.down[node]?.length));
    const others = useCoreLive((state) => nowhere && Boolean(state.heldByOthers[node]?.length));
    return mine || others;
}

/**
 * The keys a node sounds on one row of the computer's keyboard (1 to 3), this
 * page's and everyone else's, as its `row<n>` output gives them; every key
 * it sounds for 0.
 */
export function useHeldOnRow(node: string, row: number): ReadonlySet<number> {
    const all = useHeld(node);
    const mine = useCoreKeys((state) => state.holds[node] ?? EMPTY);
    const others = useCoreLive((state) => state.holdsByOthers[node] ?? EMPTY);
    return useMemo(() => {
        if (!row) return all;
        return new Set([...mine, ...others].filter((hold) => rowOfHold(hold) === row).map(keyOfHold));
    }, [all, mine, others, row]);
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
