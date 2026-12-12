/**
 * The crop of an `audio.sample`: its `start` and `end` inputs, parts of the
 * sample's length from 0 to 1 (`core/kinds/audio.sample/README.md`). Drawn
 * and dragged by `CoreSampleCrop`.
 */

/** The least part of the sample a crop keeps, as the old clip editor did. */
export const CROP_GAP = 0.005;

export interface Crop {
    start: number;
    end: number;
}

export type CropEdge = 'start' | 'end';

/** The crop with one edge moved to `at`, kept in 0 to 1 and on its side of the other edge (by the gap where the other edge leaves room). */
export function moveEdge(crop: Crop, edge: CropEdge, at: number): Crop {
    const clamp = (value: number, low: number, high: number) => Math.min(high, Math.max(low, value));
    return edge === 'start'
        ? { start: clamp(at, 0, Math.max(0, crop.end - CROP_GAP)), end: crop.end }
        : { start: crop.start, end: clamp(at, Math.min(1, crop.start + CROP_GAP), 1) };
}

/** Whether a crop leaves out any of the sample. */
export function isCropped(crop: Crop): boolean {
    return crop.start > 0 || crop.end < 1;
}
