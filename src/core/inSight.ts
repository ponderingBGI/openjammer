/**
 * Whether what shows a value can be seen, so that only what is seen is asked of the
 * engine and drawn. A card says so to its face (`Canvas/cardsInSight.ts`); what is on no
 * card is always seen.
 *
 * Only for what does nothing but show: what a value sets off must hear it wherever
 * the card is.
 */

import { createContext, useContext, useEffect, useRef } from 'react';
import { useCoreRuntime } from './coreRuntime';
import type { CoreValueHub } from './coreValues';

export interface Sight {
    readonly seen: boolean;
    /** Told each time it is no longer as it was. Returns how to stop that. */
    subscribe(changed: () => void): () => void;
}

export const SightContext = createContext<Sight>({ seen: true, subscribe: () => () => {} });

/** Begin something whenever it comes into sight, and end it as it goes. Returns how to end it for good. */
export function whileSeen(sight: Sight, begin: () => () => void): () => void {
    let end = sight.seen ? begin() : null;
    const off = sight.subscribe(() => {
        if (sight.seen) end ??= begin();
        else {
            end?.();
            end = null;
        }
    });
    return () => {
        off();
        end?.();
        end = null;
    };
}

/** Hear what the engine says of an output while it is seen, and as it comes into sight what it holds, where something else follows it. */
export function hearSeen(hub: Pick<CoreValueHub, 'subscribe' | 'get'>, sight: Sight, ref: string, hear: (said: string | undefined) => void): () => void {
    return whileSeen(sight, () => {
        const off = hub.subscribe(ref, hear);
        const holds = hub.get(ref);
        if (holds !== undefined) hear(holds);
        return off;
    });
}

/** {@link hearSeen} for a card's face. `hear` must be stable: another one subscribes anew. */
export function useSeenOutput(ref: string | null, hear: (said: string | undefined) => void): void {
    const hub = useCoreRuntime((state) => state.hub);
    const sight = useContext(SightContext);
    useEffect(() => (hub && ref ? hearSeen(hub, sight, ref, hear) : undefined), [hub, ref, sight, hear]);
}

/** The last one that was not `undefined`, while `of` is the same. */
export function useLast<T>(of: unknown, now: T | undefined): T | undefined {
    const last = useRef<{ of: unknown; said: T | undefined }>({ of, said: undefined });
    /* eslint-disable react-hooks/refs -- a memory of what was rendered, written the same however often it renders */
    if (last.current.of !== of) last.current = { of, said: undefined };
    if (now !== undefined) last.current.said = now;
    return last.current.said;
    /* eslint-enable react-hooks/refs */
}
