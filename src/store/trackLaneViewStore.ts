import { create } from 'zustand';

export interface PitchRange {
    lo: number;
    hi: number;
}

const EMPTY_RANGE: PitchRange = { lo: 48, hi: 72 };
export const LANE_HEIGHT = 72;
/** The least and the most a hand makes of a lane. */
const [LEAST, MOST] = [28, 1200];

/** The name a lane goes by while the instrument it plays has no track. */
export const laneId = (instrument: string): string => `lane:${instrument}`;

export function initialPitchRange(min: number, max: number): PitchRange {
    if (!Number.isFinite(min) || !Number.isFinite(max)) return EMPTY_RANGE;
    if (min === max) return { lo: min - 6, hi: max + 6 };
    return { lo: min - 1, hi: max + 1 };
}

export function growPitchRange(range: PitchRange, min: number, max: number): PitchRange {
    if (!Number.isFinite(min) || !Number.isFinite(max)) return range;
    const lo = min < range.lo ? min - 1 : range.lo;
    const hi = max > range.hi ? max + 1 : range.hi;
    return lo === range.lo && hi === range.hi ? range : { lo, hi };
}

/** The clip one is inside of. */
export interface InsideClip {
    trackId: string;
    clipId: string;
    /** Where in the song it was entered. */
    atTick?: number;
}

/** A lane that shows a clip from the inside: `at` 0 it is as low as ever, `at` 1 it has all the room. */
export interface OpenLaneClip {
    clipId: string;
    at: number;
    /** The pitches one looks at; on the way in, those that show its notes. */
    pitches?: PitchRange;
    /** Rows for a kit, when the hand said so; else the notes and the instrument tell. */
    drums?: boolean;
}

interface TrackLaneViewStore {
    pitchRanges: Record<string, PitchRange>;
    laneHeights: Record<string, number>;
    inside: InsideClip | null;
    /** By track: the lane of the clip one is inside of, and those still on their way back. */
    openLanes: Record<string, OpenLaneClip>;
    automationLaneByTrack: Record<string, string>;
    /** The tracks whose takes lie open under them. */
    takesByTrack: Record<string, true>;
    /** By group: 0 its lanes lie under it, 1 they are folded into it. */
    folds: Record<string, number>;
    headerWidth: number;
    rememberPitchRange: (trackId: string, range: PitchRange) => void;
    setLaneHeight: (trackId: string, height: number) => void;
    /** As high again as what is in it needs. */
    fitLane: (trackId: string) => void;
    setAllLaneHeights: (trackIds: readonly string[], height: number) => void;
    setHeaderWidth: (width: number) => void;
    enterClip: (trackId: string, clipId: string, atTick?: number) => void;
    leaveClip: () => void;
    /** Other pitches or rows in the clip one is inside of. */
    lookInside: (look: Pick<OpenLaneClip, 'pitches' | 'drums'>) => void;
    showAutomationLane: (trackId: string, laneId: string | null) => void;
    showTakes: (trackId: string, on: boolean) => void;
}

export const useTrackLaneViewStore = create<TrackLaneViewStore>((set) => ({
    pitchRanges: {},
    laneHeights: {},
    inside: null,
    openLanes: {},
    automationLaneByTrack: {},
    takesByTrack: {},
    folds: {},
    headerWidth: 148,
    rememberPitchRange: (trackId, range) => {
        set((state) => {
            const current = state.pitchRanges[trackId];
            if (current?.lo === range.lo && current.hi === range.hi) return state;
            return { pitchRanges: { ...state.pitchRanges, [trackId]: range } };
        });
    },
    setLaneHeight: (trackId, height) => set((state) => ({
        laneHeights: { ...state.laneHeights, [trackId]: Math.max(LEAST, Math.min(MOST, height)) },
    })),
    fitLane: (trackId) => set((state) => {
        const { [trackId]: _, ...laneHeights } = state.laneHeights;
        return { laneHeights };
    }),
    setAllLaneHeights: (trackIds, height) => set((state) => {
        const clamped = Math.max(LEAST, Math.min(MOST, height));
        const laneHeights = { ...state.laneHeights };
        for (const trackId of trackIds) laneHeights[trackId] = clamped;
        return { laneHeights };
    }),
    setHeaderWidth: (headerWidth) => set({ headerWidth: Math.max(120, Math.min(320, headerWidth)) }),
    enterClip: (trackId, clipId, atTick) => set((state) => (state.inside?.clipId === clipId ? state : { inside: { trackId, clipId, atTick } })),
    leaveClip: () => set({ inside: null }),
    lookInside: (look) => set((state) => {
        const lane = state.inside && state.openLanes[state.inside.trackId];
        return lane ? { openLanes: { ...state.openLanes, [state.inside!.trackId]: { ...lane, ...look } } } : state;
    }),
    showAutomationLane: (trackId, laneId) => set((state) => {
        const automationLaneByTrack = { ...state.automationLaneByTrack };
        if (laneId === null) delete automationLaneByTrack[trackId];
        else automationLaneByTrack[trackId] = laneId;
        return { automationLaneByTrack };
    }),
    showTakes: (trackId, on) => set((state) => {
        const takesByTrack = { ...state.takesByTrack };
        if (on) takesByTrack[trackId] = true;
        else delete takesByTrack[trackId];
        return { takesByTrack };
    }),
}));
