/**
 * Where an `audio.slicer` cuts its sample and which piece a key plays, as the
 * kind does (`core/kinds/audio.slicer`): pieces of the same length between the
 * two ends of the crop, and the keys past the last begin again at the first.
 */

import type { Crop } from '../../../core/sampleCrop';

/** How many pieces a value of `slices` makes. */
export const pieces = (slices: number) => Math.min(64, Math.max(1, Math.round(slices)));

/** Where a piece starts, as a part of the sample's length; the piece after the last starts at the end. */
export const cutAt = ({ start, end }: Crop, count: number, piece: number) => start + ((end - start) * piece) / count;

/** The piece a key plays. */
export const pieceOf = (key: number, first: number, count: number) => (((key - Math.round(first)) % count) + count) % count;

/** The piece at a place of the sample, or `null` outside the crop. */
export function pieceAt(crop: Crop, count: number, at: number): number | null {
    if (crop.end <= crop.start || at < crop.start || at >= crop.end) return null;
    return Math.min(count - 1, Math.floor(((at - crop.start) / (crop.end - crop.start)) * count));
}
