import { tickToBarBeat, type Timebase } from '../../song/time';
import type { Arrangement, ArrangementClip, ArrangementTrack } from '../../song/types';
import type { PitchRange } from '../../store/trackLaneViewStore';

/** An empty timeline opens on this many bars, the width of the field. */
export const FIRST_BARS = 16;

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

/** Room above the clips of a lane, and as much below them. */
export const LANE_EDGE = 4;

/** What a clip has of its lane's height: the `row`th of `of`. */
export interface Share { row: number; of: number }
const ALONE: Share = { row: 0, of: 1 };

/** Where a clip stands in its lane, in pixels from its top, and how high it is. */
export function shareBox(laneHeight: number, { row, of }: Share = ALONE): { top: number; height: number } {
    const all = laneHeight - 2 * LANE_EDGE;
    const at = (index: number) => Math.round((index * (all + 2)) / of);
    return { top: LANE_EDGE + at(row), height: Math.max(1, at(row + 1) - at(row) - 2) };
}

/** As high as one of several sounds that are heard at once is to be seen, named and taken hold of. */
const SHARED_ROW = 46;

/** How high a lane is that nobody made higher or lower: each of the voices that are sung over each other has room in it. */
export function laneFor(track: ArrangementTrack, sources: Arrangement['sources'], ppq: number, plain: number): number {
    if (track.clips.length < 2) return plain;
    const rows = Math.max(1, ...[...sharesOf(track.clips.filter((clip) => sources?.[clip.sourceId]?.kind === 'audio'), ppq).values()].map(({ of }) => of));
    return rows === 1 ? plain : Math.max(plain, rows * SHARED_ROW + 2 * LANE_EDGE);
}

/** The least a clip is for a line across it that says how loud it is. */
const LEVEL_ROOM = { width: 40, height: 24 };

/** A clip in its lane, in pixels: its box, the strip its name stands in, if it says one, and whether there is room for the line of its level. */
export function clipStands({ startTick, lengthTick }: Pick<ArrangementClip, 'startTick' | 'lengthTick'>, name: string | undefined, laneHeight: number, pxPerTick: number, share?: Share) {
    const { left, width } = clipGeometry(startTick, lengthTick, 0, pxPerTick);
    const { top, height } = shareBox(laneHeight, share);
    const strip = name !== undefined && width >= 36 && height + 2 * LANE_EDGE >= NAMED_LANE ? CLIP_NAME_HEIGHT : 0;
    return { left, width, top, height, strip, levelled: width >= LEVEL_ROOM.width && height - strip >= LEVEL_ROOM.height };
}

type Sound = Pick<ArrangementClip, 'id' | 'startTick' | 'lengthTick' | 'layerIndex'>;

/** How much two sounds may lie over each other and still be one after the other: a beat, or half of the shorter one. */
export const meeting = (a: Pick<Sound, 'lengthTick'>, b: Pick<Sound, 'lengthTick'>, ppq: number): number => Math.min(ppq, a.lengthTick / 2, b.lengthTick / 2);

/**
 * The sounds of a lane that are heard at once, a voice and the one sung over
 * it, stand above each other, the earlier one of the two on top. The others
 * are not named. A take lies over the ones it replaces.
 */
export function sharesOf(sounds: readonly Sound[], ppq: number): ReadonlyMap<string, Share> {
    const beside = new Map<Sound, Sound[]>();
    const sorted = [...sounds].sort((a, b) => a.startTick - b.startTick);
    const addEdge = (from: Sound, to: Sound) => {
        let list = beside.get(from);
        if (!list) beside.set(from, (list = []));
        list.push(to);
    };
    for (let index = 0; index < sorted.length; index++) {
        const one = sorted[index]!;
        const end = one.startTick + one.lengthTick;
        for (let next = index + 1; next < sorted.length && sorted[next]!.startTick < end; next++) {
            const other = sorted[next]!;
            const both = Math.min(end, other.startTick + other.lengthTick) - other.startTick;
            if ((one.layerIndex ?? 0) !== (other.layerIndex ?? 0) || both <= meeting(one, other, ppq)) continue;
            addEdge(one, other);
            addEdge(other, one);
        }
    }
    const rows = new Map<Sound, number>();
    const taken = new Set<number>();
    for (let i = 0; i < sounds.length; i++) {
        const sound = sounds[i]!;
        const peers = beside.get(sound);
        if (!peers) {
            rows.set(sound, 0);
            continue;
        }
        taken.clear();
        for (let j = 0; j < peers.length; j++) {
            const assigned = rows.get(peers[j]!);
            if (assigned !== undefined) taken.add(assigned);
        }
        let row = 0;
        while (taken.has(row)) row++;
        rows.set(sound, row);
    }
    const shares = new Map<string, Share>();
    const seen = new Set<Sound>();
    for (const sound of beside.keys()) {
        if (seen.has(sound)) continue;
        const together = [sound];
        seen.add(sound);
        let maxRow = rows.get(sound)!;
        for (let i = 0; i < together.length; i++) {
            const peers = beside.get(together[i]!)!;
            for (let j = 0; j < peers.length; j++) {
                const other = peers[j]!;
                if (seen.has(other)) continue;
                seen.add(other);
                together.push(other);
                const r = rows.get(other)!;
                if (r > maxRow) maxRow = r;
            }
        }
        const of = maxRow + 1;
        for (let i = 0; i < together.length; i++) {
            const one = together[i]!;
            if (one.id !== undefined) shares.set(one.id, { row: rows.get(one)!, of });
        }
    }
    return shares;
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

/** How far along the lanes are rendered at a time, in pixels: within it they only scroll. */
export const STRETCH_PX = 512;

/** The stretch of the lanes to render for what is seen of them, which is a little more. */
export function stretchInSight(left: number, width: number): { from: number; to: number } {
    return { from: Math.max(0, Math.floor(left / STRETCH_PX)) * STRETCH_PX, to: Math.ceil((left + width) / STRETCH_PX) * STRETCH_PX };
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
    precomputedOffsets?: number[],
): VirtualizationWindow {
    let offsets: number[];
    if (precomputedOffsets && precomputedOffsets.length === heights.length + 1) {
        offsets = precomputedOffsets;
    } else {
        offsets = new Array<number>(heights.length + 1);
        offsets[0] = 0;
        for (let index = 0; index < heights.length; index++) {
            offsets[index + 1] = offsets[index]! + heights[index]!;
        }
    }
    const n = heights.length;
    const laneTop = Math.max(0, view.top - rulerHeight);
    const laneBottom = Math.max(laneTop, laneTop + Math.max(0, view.height - rulerHeight));
    // First index where offsets[i + 1] > laneTop (monotonic because heights >= 0).
    let lo = 0;
    let hi = n;
    while (lo < hi) {
        const mid = (lo + hi) >>> 1;
        if (offsets[mid + 1]! <= laneTop) lo = mid + 1;
        else hi = mid;
    }
    const firstVisible = lo;
    // First index >= firstVisible where offsets[i] >= laneBottom.
    lo = firstVisible;
    hi = n;
    while (lo < hi) {
        const mid = (lo + hi) >>> 1;
        if (offsets[mid]! < laneBottom) lo = mid + 1;
        else hi = mid;
    }
    const lastVisible = lo;
    const firstLane = n === 0 ? 0 : Math.max(0, firstVisible - 1);
    const lastLane = Math.min(n, Math.max(lastVisible + 1, view.height <= rulerHeight ? firstLane + 3 : firstLane + 1));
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
