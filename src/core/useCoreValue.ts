/**
 * React access to live output values: a reader that renders at most once a
 * frame, and a meter driver that does not render at all.
 */

import { useCallback, useContext, useEffect, useSyncExternalStore, type RefObject } from 'react';
import type { MeterHandle } from '@openjammer/oj-ui';
import { useCoreRuntime } from './coreRuntime';
import { hearSeen, SightContext, useLast } from './inSight';

const nothing = () => () => {};

/**
 * The newest value the engine said for an output (`node.port`), as text, or
 * `undefined` before it has said one. `null` reads nothing and watches nothing.
 */
export function useCoreValue(ref: string | null): string | undefined {
    const hub = useCoreRuntime((state) => state.hub);
    // Stable while the output is the same, or every render would subscribe anew.
    const subscribe = useCallback((changed: () => void) => (hub && ref ? hub.subscribe(ref, changed) : nothing()), [hub, ref]);
    const read = useCallback(() => (hub && ref ? hub.get(ref) : undefined), [hub, ref]);
    return useSyncExternalStore(subscribe, read);
}

/**
 * {@link useCoreValue} for what only shows it, on a card: out of sight it asks for nothing and
 * stays at what it saw last. `shut`: it cannot be seen now though its card is.
 */
export function useSeenValue(ref: string | null, shut = false): string | undefined {
    const hub = useCoreRuntime((state) => state.hub);
    const sight = useContext(SightContext);
    const asks = hub !== null && ref !== null && !shut;
    const subscribe = useCallback((changed: () => void) => (asks ? hearSeen(hub, sight, ref, changed) : nothing()), [asks, hub, ref, sight]);
    const read = useCallback(() => (asks ? hub.get(ref) : undefined), [asks, hub, ref]);
    return useLast(ref, useSyncExternalStore(subscribe, read));
}

/** Drive a {@link MeterHandle} from an output holding a 0..1 level, with no React work per value. */
export function useCoreMeter(ref: string | null, meter: RefObject<MeterHandle | null>): void {
    const hub = useCoreRuntime((state) => state.hub);
    const sight = useContext(SightContext);
    useEffect(() => {
        if (!hub || !ref) return undefined;
        const show = (value: string | undefined) => meter.current?.setSignal(Number(value ?? 0));
        show(hub.get(ref));
        return hearSeen(hub, sight, ref, show);
    }, [hub, ref, meter, sight]);
}
