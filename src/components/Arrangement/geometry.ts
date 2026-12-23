import { tickToBarBeat, type Timebase } from '../../song/time';
import type { PitchRange } from '../../store/trackLaneViewStore';

export function tickToPx(tick: number, leftTick: number, pxPerTick: number): number {
    return (tick - leftTick) * pxPerTick;
}

export function clipGeometry(startTick: number, lengthTick: number, leftTick: number, pxPerTick: number) {
    return {
        left: tickToPx(startTick, leftTick, pxPerTick),
        width: Math.max(1, lengthTick * pxPerTick),
    };
}

/** The narrowest a note is drawn, in a clip and as ink: a drum hit has no length to show. */
export const LEAST_NOTE = 3;
/** The strip a clip's name stands in, above its notes. */
export const CLIP_NAME_HEIGHT = 18;
/** The lowest lane that has room for one. */
export const NAMED_LANE = 30;

/**
 * Where the pitches stand in a clip as high as `height`: `top + (range.hi - pitch) * row`.
 * The same for a clip's picture, the ink, a take on its way and the notes one
 * is inside of, so a note never moves because something else draws it.
 */
export function pitchRows(range: PitchRange, height: number, { above = CLIP_NAME_HEIGHT, below = 4 }: { above?: number; below?: number } = {}): { top: number; row: number } {
    return { top: above, row: Math.max(1, height - above - below) / Math.max(1, range.hi - range.lo + 1) };
}

/** A stretch of a clip's picture, in pixels from the clip's start. */
export interface Part { left: number; width: number }

/** What a clip's picture is painted in: wide enough that scrolling seldom paints again, far below the widest canvas a browser draws. */
const SHEET_PX = 2048;

/** The sheets of a clip's picture that are in sight. A long clip zoomed far in is wider than any canvas. */
export function partInSight(clip: Part, sight: Part): Part {
    const from = Math.max(0, Math.floor((sight.left - clip.left) / SHEET_PX) * SHEET_PX);
    const to = Math.min(clip.width, Math.ceil((sight.left + sight.width - clip.left) / SHEET_PX) * SHEET_PX);
    const left = Math.min(from, clip.width);
    return { left, width: Math.max(0, to - left) };
}

/** Bars occupied by [startTick, endTick): an end exactly on a bar line stays in the preceding bar. */
export function clipBarSpan(tb: Timebase, startTick: number, lengthTick: number): { startBar: number; endBar: number } {
    const startBar = tickToBarBeat(tb, startTick).bar;
    const endExclusive = startTick + Math.max(0, lengthTick);
    const lastOccupiedTick = endExclusive > startTick ? endExclusive - 1 : startTick;
    return { startBar, endBar: tickToBarBeat(tb, lastOccupiedTick).bar };
}

interface VirtualizationWindow {
    offsets: number[];
    firstLane: number;
    lastLane: number;
    laneTop: number;
    visibleStartTick: number;
    visibleEndTick: number;
}

/** Pure arrangement viewport math shared by rendering and performance benches. */
export function virtualizationWindow(
    heights: readonly number[],
    view: { left: number; top: number; width: number; height: number },
    pxPerTick: number,
    headerWidth: number,
    rulerHeight: number,
): VirtualizationWindow {
    const offsets = new Array<number>(heights.length + 1);
    offsets[0] = 0;
    for (let index = 0; index < heights.length; index++) {
        offsets[index + 1] = offsets[index]! + heights[index]!;
    }
    const laneTop = Math.max(0, view.top - rulerHeight);
    const laneBottom = Math.max(laneTop, laneTop + Math.max(0, view.height - rulerHeight));
    let firstVisible = 0;
    while (firstVisible < heights.length && offsets[firstVisible + 1]! <= laneTop) firstVisible += 1;
    let lastVisible = firstVisible;
    while (lastVisible < heights.length && offsets[lastVisible]! < laneBottom) lastVisible += 1;
    const firstLane = heights.length === 0 ? 0 : Math.max(0, firstVisible - 1);
    const lastLane = Math.min(heights.length, Math.max(lastVisible + 1, view.height <= rulerHeight ? firstLane + 3 : firstLane + 1));
    const fieldViewportWidth = Math.max(1, view.width - headerWidth);
    return {
        offsets,
        firstLane,
        lastLane,
        laneTop,
        visibleStartTick: Math.max(0, view.left / pxPerTick),
        visibleEndTick: (view.left + fieldViewportWidth) / pxPerTick,
    };
}
