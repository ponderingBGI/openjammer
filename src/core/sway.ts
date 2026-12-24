/** Movement on a dial, as the engine works it out (`oj-core`'s `offset.rs`), for the dial to draw. */

import type { Sway } from './nodeKeys';

/** Where a dial set to `own` is with `by` of its whole way added, from -1 to 1. */
export function swayed({ min, max }: Pick<Sway, 'min' | 'max'>, own: number, by: number): number {
    if (!Number.isFinite(min) || !Number.isFinite(max)) return own + by;
    const moved = min > 0 && max / min >= 100 ? own * (max / min) ** by : own + by * (max - min);
    return Math.min(max, Math.max(min, moved));
}

/** Where the movement takes a dial set to `own`, with its source at 0 and at 1. */
export const swingOf = (sway: Sway, own: number): [number, number] =>
    [swayed(sway, own, -sway.rest * sway.depth), swayed(sway, own, (1 - sway.rest) * sway.depth)];
