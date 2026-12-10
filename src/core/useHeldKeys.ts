/**
 * The keys a node sounds, for the faces that draw a keyboard: those this page
 * holds down on it (`coreKeys`) and those others play on it (`played` lines,
 * `coreLiveStore`), and the node whose notes an instrument hears.
 */

import { useMemo } from 'react';
import { useCoreKeys } from './coreKeys';
import { useCoreLive } from './coreLiveStore';
import { useCoreRuntime } from './coreRuntime';

const EMPTY: readonly number[] = [];

/** The keys a node sounds: this page's and everyone else's. */
export function useHeld(node: string): ReadonlySet<number> {
    const mine = useCoreKeys((state) => state.down[node] ?? EMPTY);
    const others = useCoreLive((state) => state.heldByOthers[node] ?? EMPTY);
    return useMemo(() => new Set([...mine, ...others]), [mine, others]);
}

/**
 * The node whose notes come into an instrument's `notes`, read off the patch
 * when the wires into it change (`stamp`: its driven map), or `null`.
 */
export function useNotesFrom(node: string, stamp: unknown): string | null {
    const session = useCoreRuntime((state) => state.binding?.session);
    return useMemo(() => {
        const from = session?.patch.wires.get(`${node}.notes`);
        return from ? from.slice(0, from.lastIndexOf('.')) : null;
        // eslint-disable-next-line react-hooks/exhaustive-deps -- the stamp changes when the wires into this node do
    }, [session, node, stamp]);
}
