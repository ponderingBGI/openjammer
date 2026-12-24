/**
 * Where an `audio.slicer` cuts its sample and which piece a key plays, as the
 * kind does (`core/kinds/audio.slicer`): a piece from the start of the crop and
 * from each of the strongest hits in it, or pieces of the same length when it
 * has none. The keys past the last begin again at the first.
 */

import type { Crop } from './sampleCrop';

/** A piece is not shorter than this at the start of the crop: a hit there is the first piece. */
const NEAR = 0.03;

/** How many pieces a value of `slices` makes at most. */
export const pieces = (slices: number) => Math.min(64, Math.max(1, Math.round(slices)));

/** Where each piece starts and the last one ends, as parts of the sample's length. `hits` in seconds, the strongest first. */
export function cutsOf({ start, end }: Crop, slices: number, hits: readonly number[], seconds: number): number[] {
    const most = pieces(slices);
    const inside = seconds > 0 ? hits.map((hit) => hit / seconds).filter((at) => at >= start + NEAR / seconds && at < end).slice(0, most - 1) : [];
    if (inside.length) return [start, ...inside.sort((a, b) => a - b), end];
    return Array.from({ length: most + 1 }, (_, piece) => start + ((end - start) * piece) / most);
}

/** The piece a key plays. */
export const pieceOf = (key: number, first: number, count: number) => (((key - Math.round(first)) % count) + count) % count;

/** The piece at a place of the sample, or `null` outside the crop. */
export function pieceAt(cuts: readonly number[], at: number): number | null {
    const last = cuts.length - 1;
    if (!(at >= cuts[0]! && at < cuts[last]!)) return null;
    return cuts.filter((cut) => cut <= at).length - 1;
}
