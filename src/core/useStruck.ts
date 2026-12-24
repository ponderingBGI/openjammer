/** Every note that comes into a node, as it begins, whoever plays it: the keys, the song, a sequencer. */

import { useEffect } from 'react';
import { readNotes } from './cableFeed';
import { splitStoreId } from './coreGroups';
import { KEY_VELOCITY } from './coreKeys';
import { useCoreRuntime } from './coreRuntime';

/** `from` is the output that is wired into the notes of `node`, as its own scope names it (`coreDriven`). `holds` is told the keys that are down, each time they are others; who asks for them hears those too that are down already as it first looks. */
export function useStruck(node: string, from: string | undefined, hear: (key: number, velocity: number) => void, holds?: (keys: readonly number[]) => void): void {
    const hub = useCoreRuntime((state) => state.hub);
    useEffect(() => {
        if (!hub || !from) return;
        const { holder } = splitStoreId(node);
        const ref = holder === null ? from : `${holder}/${from}`;
        // Followed already, by its cable say, it is known where it stands: the next one is news.
        const stands = hub.listening(ref) ? hub.get(ref) : undefined;
        /** How many had begun when it was last said. What began before anybody looked is past. */
        let known = stands === undefined ? null : readNotes(stands).count;
        return hub.subscribe(ref, (said) => {
            if (said === undefined) return;
            const { count, began, held } = readNotes(said);
            const fresh = known === null ? 0 : count - known;
            // A song that has just begun may have sounded its first notes before anybody could look.
            if (known === null && holds) for (const key of held) hear(key, [...began].reverse().find((one) => one.key === key)?.velocity ?? KEY_VELOCITY);
            known = count;
            if (fresh > 0) for (const { key, velocity } of began.slice(-fresh)) hear(key, velocity);
            holds?.(held);
        });
    }, [hub, node, from, hear, holds]);
}
