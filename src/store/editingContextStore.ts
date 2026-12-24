import type { Strip } from '../song/strips';
import { barStart, meterAt, type Timebase } from '../song/time';
import { create } from 'zustand';
import type { ArrangementTrack } from '../song/types';
import type { EditingSurfaceId as SurfaceId } from './uiViewStore';

export type GridUnit = 'none' | 'adaptive' | 'bar' | 'beat' | '1/2' | '1/3' | '1/4' | '1/5' | '1/6' | '1/7' | '1/8' | '1/10' | '1/12' | '1/14' | '1/16' | '1/20' | '1/24' | '1/28' | '1/32' | '1/8t';
type SnapMode = 'off' | 'magnetic';
type SnapTarget = 'grid' | 'other' | 'both';
type EditMode = 'slide' | 'ripple' | 'lock';
type ZoomFocus = 'mouse' | 'playhead' | 'center';

interface StepEntryState {
    trackId: string | null;
    positionTick: number;
    length: GridUnit;
    velocity: number;
    channel: number;
    octave: number;
    pitch: number;
}

export interface ObjectSelection {
    clipIds: string[];
    noteIds: string[];
    trackIds: string[];
    sectionIds: string[];
    automationPointIds: string[];
    timeRange: TimeRangeSelection | null;
}

export interface TimeRangeSelection {
    fromTick: number;
    toTick: number;
    trackIds: string[];
}

type SelectionSnapshot = ObjectSelection;

interface SurfaceSelectionHistory {
    entries: SelectionSnapshot[];
    index: number;
    depth: number;
    before: SelectionSnapshot | null;
}

interface ClipDragPreview {
    clipId: string;
    sourceTrackId: string;
    hoveredTrackId: string;
    /** The tracks to be made under them all, while the hand is there. */
    below: readonly ArrangementTrack[];
    x: number;
    y: number;
    width: number;
    height: number;
    copy: boolean;
    /** VIEW ONLY — the tick the clip would land on, for the drag readout chip. */
    tick: number;
    /**
     * VIEW ONLY — where the gesture started, taken from the pre-gesture
     * document, so the readout can show an honest delta rather than a delta
     * measured against a value the preview has already moved.
     */
    originTick: number;
    /**
     * VIEW ONLY — the drop is a no-op. `moveClips` skips locked clips, so this
     * is the one genuinely invalid drop the document model has; saying so before
     * the release is more honest than a gesture that silently does nothing.
     */
    locked: boolean;
}

interface SurfaceViewport {
    pxPerTick: number;
    leftTick: number;
    yOrigin: number;
    zoomFocus: ZoomFocus;
    /** U11: four real tools. `'time'` was a fifth name nothing ever read. */
    tool: 'select' | 'draw' | 'erase' | 'knife';
    selection: ObjectSelection;
}

const DEFAULT_PX_PER_TICK = 38.75 / (960 * 4);
export const CHOSEN = ['clipIds', 'noteIds', 'trackIds', 'sectionIds', 'automationPointIds'] as const;

export const emptySelection = (): ObjectSelection => ({ clipIds: [], noteIds: [], trackIds: [], sectionIds: [], automationPointIds: [], timeRange: null });
const makeViewport = (): SurfaceViewport => ({
    pxPerTick: DEFAULT_PX_PER_TICK,
    leftTick: 0,
    yOrigin: 0,
    zoomFocus: 'mouse',
    tool: 'select',
    selection: emptySelection(),
});

/** As close as `pxPerTick`, or as the timeline goes: a bar is 4 px wide at the least, and 4000 at the most. */
export const asCloseAs = (pxPerTick: number, ticksPerBar: number): number => Math.max(4 / ticksPerBar, Math.min(4000 / ticksPerBar, pxPerTick));

export function zoomAroundPointer(viewport: Pick<SurfaceViewport, 'pxPerTick' | 'leftTick'>, pointerPx: number, factor: number, ticksPerBar: number): Pick<SurfaceViewport, 'pxPerTick' | 'leftTick'> {
    const pxPerTick = asCloseAs(viewport.pxPerTick * factor, ticksPerBar);
    const anchorTick = viewport.leftTick + pointerPx / viewport.pxPerTick;
    return { pxPerTick, leftTick: Math.max(0, anchorTick - pointerPx / pxPerTick) };
}

const divisions: Partial<Record<GridUnit, number>> = {
    '1/2': 2, '1/3': 3, '1/4': 4, '1/5': 5, '1/6': 6, '1/7': 7, '1/8': 8,
    '1/8t': 12, '1/10': 10, '1/12': 12, '1/14': 14, '1/16': 16, '1/20': 20,
    '1/24': 24, '1/28': 28, '1/32': 32,
};

/** Lines closer than this are neither drawn nor held to. */
export const GRID_MIN_PX = 9;

/**
 * One cell of the grid. The adaptive one halves the beat for as long as its
 * lines stand apart, so a hand only ever lands on what it sees; a beat too
 * narrow for that makes it the bar.
 */
export function gridTicks(unit: GridUnit, ticksPerBeat: number, ticksPerBar: number, pxPerTick = Infinity, unscaled = false): number | null {
    if (unit === 'none') return null;
    if (unit === 'bar') return ticksPerBar;
    if (unit === 'beat') return ticksPerBeat;
    if (unit === 'adaptive') {
        const cell = [8, 4, 2, 1].map((parts) => ticksPerBeat / parts).find((ticks) => ticks * pxPerTick >= GRID_MIN_PX);
        return cell ?? ticksPerBar;
    }
    let ticks = ticksPerBeat * 4 / divisions[unit]!;
    if (!unscaled) while (ticks * pxPerTick < 25 && ticks < ticksPerBar) ticks *= 2;
    return ticks;
}

/** The cell of the grid at a place in the song, for `snapTimeline`: cells are counted from their bar line, and end at the next. */
export function gridAt(tb: Timebase, unit: GridUnit, tick: number, pxPerTick?: number, unscaled?: boolean): { gridUnitTicks: number | null; relativeOffsetTick: number; gridEndTick: number } {
    const { ticksPerBeat, ticksPerBar } = meterAt(tb, tick);
    const bar = barStart(tb, tick);
    return { gridUnitTicks: gridTicks(unit, ticksPerBeat, ticksPerBar, pxPerTick, unscaled), relativeOffsetTick: bar, gridEndTick: bar + ticksPerBar };
}

interface TimelineSnapResult { tick: number; indicatorTick: number | null; target: 'grid' | 'anchor' | null }

function nearestLine(tick: number, cell: number, from: number, end: number): number {
    const line = Math.round((tick - from) / cell) * cell + from;
    // The last cell of a bar may be a short one.
    return line > end || end - tick < Math.abs(line - tick) ? end : line;
}

/** Magnetic timeline snap. Meaningful anchors win equal-distance ties. */
export function snapTimeline(options: {
    rawTick: number;
    gridUnitTicks: number | null;
    anchorTicks?: readonly number[];
    pxPerTick: number;
    mode: SnapMode;
    invert?: boolean;
    /** Where the cells are counted from. */
    relativeOffsetTick?: number;
    /** The next line of the grid whatever the cell is, such as a bar line. */
    gridEndTick?: number;
    target?: SnapTarget;
}): TimelineSnapResult {
    const { rawTick, pxPerTick, gridUnitTicks, mode, invert = false, relativeOffsetTick = 0, gridEndTick = Infinity, target = 'both' } = options;
    const enabled = (mode === 'magnetic') !== invert;
    if (!enabled) return { tick: rawTick, indicatorTick: null, target: null };
    const grid = target !== 'other' && gridUnitTicks && gridUnitTicks * pxPerTick >= 3
        ? nearestLine(rawTick, gridUnitTicks, relativeOffsetTick, gridEndTick)
        : null;
    const anchor = target !== 'grid' ? (options.anchorTicks ?? []).reduce<number | null>((best, value) => best === null || Math.abs(value - rawTick) < Math.abs(best - rawTick) ? value : best, null) : null;
    const gridDistance = grid === null ? Infinity : Math.abs(grid - rawTick) * pxPerTick;
    const anchorDistance = anchor === null ? Infinity : Math.abs(anchor - rawTick) * pxPerTick;
    const useAnchor = anchorDistance <= 18 && anchorDistance <= gridDistance;
    const tick = useAnchor ? anchor! : grid ?? rawTick;
    return { tick, indicatorTick: Math.abs(tick - rawTick) * pxPerTick >= 1 ? tick : null, target: useAnchor ? 'anchor' : grid === null ? null : 'grid' };
}

/** What the strip below the notes shows: how hard they are played, or how far they are bent (`song/strips.ts`). */
export type NoteStrip = 'velocity' | Strip;

interface EditingContextState {
    snapMode: SnapMode;
    snapTarget: SnapTarget;
    gridUnit: GridUnit;
    editMode: EditMode;
    drawVelocity: number;
    /** How long the next note is, in ticks: as long as the last one that was touched. `null` for a square of the grid. */
    drawLength: number | null;
    /** Inside a clip the notes of the other tracks show through. */
    ghostNotes: boolean;
    noteStrip: NoteStrip;
    /** Notes go up and down by the steps of the song's key, and new ones land on them. */
    stayInKey: boolean;
    stepEntry: StepEntryState;
    enteredTrackId: string | null;
    enteredClipId: string | null;
    selectionHistoryBySurface: Record<SurfaceId, SurfaceSelectionHistory>;
    dragActive: boolean;
    activeClipDragIds: string[];
    clipDragPreview: ClipDragPreview | null;
    snapIndicatorTick: number | null;
    /** The section or mark whose name is being written. */
    namingLocationId: string | null;
    followPlayhead: boolean;
    viewports: Record<SurfaceId, SurfaceViewport>;
    setGridUnit: (gridUnit: GridUnit) => void;
    toggleSnap: () => void;
    setEditMode: (mode: EditMode) => void;
    setDragActive: (active: boolean) => void;
    setActiveClipDragIds: (ids: string[]) => void;
    setClipDragPreview: (preview: ClipDragPreview | null) => void;
    setSnapIndicatorTick: (tick: number | null) => void;
    setSelection: (surface: SurfaceId, selection: Partial<ObjectSelection>) => void;
    /** The whole of what is chosen, as it was at some moment. */
    putSelection: (surface: SurfaceId, selection: ObjectSelection) => void;
    clearSelection: (surface: SurfaceId) => void;
    beginSelectionOp: (surface: SurfaceId) => void;
    commitSelectionOp: (surface: SurfaceId) => void;
    abortSelectionOp: (surface: SurfaceId) => void;
    beginSelectionOpHistory: (surface?: SurfaceId) => void;
    undoSelection: (surface: SurfaceId) => void;
    redoSelection: (surface: SurfaceId) => void;
    setViewport: (surface: SurfaceId, patch: Partial<SurfaceViewport>) => void;
    zoomAt: (surface: SurfaceId, pointerPx: number, factor: number, ticksPerBar: number) => void;
    setStepEntry: (patch: Partial<StepEntryState>) => void;
}

export const useEditingContextStore = create<EditingContextState>((set) => ({
    snapMode: 'magnetic',
    snapTarget: 'grid',
    gridUnit: 'adaptive',
    editMode: 'slide',
    drawVelocity: 96,
    drawLength: null,
    ghostNotes: true,
    noteStrip: 'velocity',
    stayInKey: false,
    stepEntry: { trackId: null, positionTick: 0, length: '1/16', velocity: 96, channel: 1, octave: 4, pitch: 60 },
    enteredTrackId: null,
    enteredClipId: null,
    selectionHistoryBySurface: {
        canvas: { entries: [emptySelection()], index: 0, depth: 0, before: null },
        arrangement: { entries: [emptySelection()], index: 0, depth: 0, before: null },
    },
    dragActive: false,
    activeClipDragIds: [],
    clipDragPreview: null,
    snapIndicatorTick: null,
    namingLocationId: null,
    followPlayhead: true,
    viewports: { canvas: makeViewport(), arrangement: makeViewport() },
    setGridUnit: (gridUnit) => set({ gridUnit }),
    toggleSnap: () => set((state) => ({ snapMode: state.snapMode === 'magnetic' ? 'off' : 'magnetic' })),
    setEditMode: (editMode) => set({ editMode }),
    setDragActive: (dragActive) => set({ dragActive }),
    setActiveClipDragIds: (activeClipDragIds) => set({ activeClipDragIds }),
    setClipDragPreview: (clipDragPreview) => set({ clipDragPreview }),
    setSnapIndicatorTick: (snapIndicatorTick) => set({ snapIndicatorTick }),
    setSelection: (surface, patch) => set((state) => {
        const selection = { ...state.viewports[surface].selection, ...patch };
        // One kind of thing is in the hand at a time, so Delete never takes along what was chosen before and is out of sight.
        // A section is the exception: its name, and all the time it goes on for.
        if (patch.timeRange) for (const kind of CHOSEN) selection[kind] = kind === 'sectionIds' ? patch.sectionIds ?? [] : [];
        else if (CHOSEN.some((kind) => patch[kind]?.length)) {
            selection.timeRange = null;
            for (const kind of CHOSEN) if (!patch[kind]) selection[kind] = [];
        }
        return { viewports: { ...state.viewports, [surface]: { ...state.viewports[surface], selection } } };
    }),
    putSelection: (surface, selection) => set((state) => ({ viewports: { ...state.viewports, [surface]: { ...state.viewports[surface], selection: structuredClone(selection) } } })),
    clearSelection: (surface) => set((state) => ({ viewports: { ...state.viewports, [surface]: { ...state.viewports[surface], selection: emptySelection() } } })),
    beginSelectionOp: (surface) => set((state) => ({
        selectionHistoryBySurface: {
            ...state.selectionHistoryBySurface,
            [surface]: {
                ...state.selectionHistoryBySurface[surface],
                depth: state.selectionHistoryBySurface[surface].depth + 1,
                before: state.selectionHistoryBySurface[surface].depth === 0
                    ? structuredClone(state.viewports[surface].selection)
                    : state.selectionHistoryBySurface[surface].before,
            },
        },
    })),
    commitSelectionOp: (surface) => set((state) => {
        const history = state.selectionHistoryBySurface[surface];
        if (history.depth === 0) return {};
        if (history.depth > 1) return { selectionHistoryBySurface: { ...state.selectionHistoryBySurface, [surface]: { ...history, depth: history.depth - 1 } } };
        const current = structuredClone(state.viewports[surface].selection);
        const top = history.entries[history.index];
        const next = top && JSON.stringify(top) === JSON.stringify(current)
            ? { ...history, depth: 0, before: null }
            : { entries: [current, ...history.entries.slice(history.index)].slice(0, 100), index: 0, depth: 0, before: null };
        return { selectionHistoryBySurface: { ...state.selectionHistoryBySurface, [surface]: next } };
    }),
    abortSelectionOp: (surface) => set((state) => {
        const history = state.selectionHistoryBySurface[surface];
        if (history.depth === 0 || !history.before) return {};
        return {
            viewports: { ...state.viewports, [surface]: { ...state.viewports[surface], selection: structuredClone(history.before) } },
            selectionHistoryBySurface: { ...state.selectionHistoryBySurface, [surface]: { ...history, depth: 0, before: null } },
        };
    }),
    beginSelectionOpHistory: (surface = 'arrangement') => set((state) => ({
        selectionHistoryBySurface: { ...state.selectionHistoryBySurface, [surface]: { entries: [structuredClone(state.viewports[surface].selection)], index: 0, depth: 0, before: null } },
    })),
    undoSelection: (surface) => set((state) => {
        const history = state.selectionHistoryBySurface[surface];
        const index = Math.min(history.entries.length - 1, history.index + 1);
        const selection = history.entries[index];
        return selection ? { selectionHistoryBySurface: { ...state.selectionHistoryBySurface, [surface]: { ...history, index } }, viewports: { ...state.viewports, [surface]: { ...state.viewports[surface], selection: structuredClone(selection) } } } : {};
    }),
    redoSelection: (surface) => set((state) => {
        const history = state.selectionHistoryBySurface[surface];
        const index = Math.max(0, history.index - 1);
        const selection = history.entries[index];
        return selection ? { selectionHistoryBySurface: { ...state.selectionHistoryBySurface, [surface]: { ...history, index } }, viewports: { ...state.viewports, [surface]: { ...state.viewports[surface], selection: structuredClone(selection) } } } : {};
    }),
    setViewport: (surface, patch) => set((state) => ({ viewports: { ...state.viewports, [surface]: { ...state.viewports[surface], ...patch } } })),
    zoomAt: (surface, pointerPx, factor, ticksPerBar) => set((state) => ({ viewports: { ...state.viewports, [surface]: { ...state.viewports[surface], ...zoomAroundPointer(state.viewports[surface], pointerPx, factor, ticksPerBar) } } })),
    setStepEntry: (patch) => set((state) => ({ stepEntry: { ...state.stepEntry, ...patch } })),
}));
