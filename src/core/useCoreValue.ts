/**
 * React access to live output values: a reader that renders at most once a
 * frame, and a meter driver that does not render at all.
 */

import { useCallback, useEffect, useSyncExternalStore, type RefObject } from 'react';
import type { MeterHandle } from '@openjammer/oj-ui';
import { useCoreRuntime } from './coreRuntime';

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

/** Drive a {@link MeterHandle} from an output holding a 0..1 level, with no React work per value. */
export function useCoreMeter(ref: string | null, meter: RefObject<MeterHandle | null>): void {
    const hub = useCoreRuntime((state) => state.hub);
    useEffect(() => {
        if (!hub || !ref) return undefined;
        const show = (value: string | undefined) => meter.current?.setSignal(Number(value ?? 0));
        show(hub.get(ref));
        return hub.subscribe(ref, show);
    }, [hub, ref, meter]);
}
