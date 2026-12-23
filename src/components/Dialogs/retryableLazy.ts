/**
 * `React.lazy` that can be made again: React keeps a rejected lazy for good,
 * so a dialog whose chunk did not load (`LazyDialog`) asks for a fresh one,
 * which imports again.
 */

import { lazy, type ComponentType } from 'react';

type Load = () => Promise<{ default: ComponentType }>;

/** A lazy dialog whose failed load can be tried again. */
export interface RetryableLazy {
    /** The lazy in use. */
    get: () => ComponentType;
    /** Replaces it with a fresh one, after a failed load. */
    renew: () => void;
    /** How many times it was made again (a key that changes with each fresh one). */
    attempts: () => number;
}

export function retryableLazy(load: Load): RetryableLazy {
    let current = lazy(load);
    let made = 0;
    return {
        get: () => current,
        renew: () => {
            current = lazy(load);
            made += 1;
        },
        attempts: () => made,
    };
}
