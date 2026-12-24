import { useEffect, useRef, useState } from 'react';
import { useCoreLibraryPanel } from '../../core/coreLibraryPanel';
import type { SoundLetGo } from '../../core/coreSamples';
import { nodeName } from '../../engine/registry';
import type { GraphNode } from '../../engine/types';

/**
 * The library, open for a place on this card: the sound chosen there, or the file
 * that is added there, goes into it. `waits` is the place that waits, which shows
 * it; pressed again, nothing waits.
 */
export function useFromLibrary<Place extends string | number>(node: GraphNode, take: (place: Place, sound: SoundLetGo) => void): { waits: Place | null; press: (place: Place) => void } {
    const [place, setPlace] = useState<Place | null>(null);
    const open = useCoreLibraryPanel((state) => state.waits?.node === node.id);
    const waits = open ? place : null;
    const latest = useRef(take);
    useEffect(() => { latest.current = take; });
    useEffect(() => () => useCoreLibraryPanel.getState().waitedFor(node.id), [node.id]);
    return {
        waits,
        press: (next) => {
            const { waitFor, waitedFor } = useCoreLibraryPanel.getState();
            if (waits === next) return waitedFor(node.id);
            setPlace(next);
            waitFor({ node: node.id, name: nodeName(node), take: (sound) => latest.current(next, sound) });
        },
    };
}
