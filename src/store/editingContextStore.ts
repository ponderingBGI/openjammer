import { create } from 'zustand';
import type { EditingSurfaceId as SurfaceId } from './uiViewStore';

export type GridUnit = 'none' | 'adaptive' | 'bar' | 'beat' | '1/2' | '1/3' | '1/4' | '1/5' | '1/6' | '1/7' | '1/8' | '1/10' | '1/12' | '1/14' | '1/16' | '1/20' | '1/24' | '1/28' | '1/32' | '1/8t';
export type SnapMode = 'off' | 'magnetic';
export type SnapTarget = 'grid' | 'other' | 'both';
export type EditMode = 'slide' | 'ripple' | 'lock';
export type RippleScope = 'selected' | 'all' | 'interview';
export type ZoomFocus = 'mouse' | 'playhead' | 'center';
export type NoteOverlapPolicy = 'relax' | 'reject' | 'replace' | 'truncate-existing' | 'truncate-addition' | 'extend';

export interface StepEntryState {
    trackId: string | null;
    positionTick: number;
    length: GridUnit;
    velocity: number;
    channel: number;
    octave: number;
    chordMode: boolean;
    triplet: boolean;
    dotted: boolean;
    sustain: boolean;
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

export type SelectionSnapshot = ObjectSelection;

interface SurfaceSelectionHistory {
    entries: SelectionSnapshot[];
    index: number;
    depth: number;
    before: SelectionSnapshot | null;
}

export interface ClipDragPreview {
    clipId: string;
    sourceTrackId: string;
    hoveredTrackId: string;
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

export interface SurfaceViewport {
    pxPerTick: number;
    leftTick: number;
    yOrigin: number;
    zoomFocus: ZoomFocus;
    /** U11: four real tools. `'time'` was a fifth name nothing ever read. */
    tool: 'select' | 'draw' | 'erase' | 'knife';
    selection: ObjectSelection;
}

const DEFAULT_PX_PER_TICK = 38.75 / (960 * 4);
export const emptySelection = (): ObjectSelection => ({ clipIds: [], noteIds: [], trackIds: [], sectionIds: [], automationPointIds: [], timeRange: null });
const makeViewport = (): SurfaceViewport => ({
    pxPerTick: DEFAULT_PX_PER_TICK,
    leftTick: 0,
    yOrigin: 0,
    zoomFocus: 'mouse',
    tool: 'select',
    selection: emptySelection(),
});

export function zoomAroundPointer(viewport: Pick<SurfaceViewport, 'pxPerTick' | 'leftTick'>, pointerPx: number, factor: number, ticksPerBar: number): Pick<SurfaceViewport, 'pxPerTick' | 'leftTick'> {
    const min = 4 / ticksPerBar;
    const max = 4000 / ticksPerBar;
    const pxPerTick = Math.max(min, Math.min(max, viewport.pxPerTick * factor));
    const anchorTick = viewport.leftTick + pointerPx / viewport.pxPerTick;
    return { pxPerTick, leftTick: Math.max(0, anchorTick - pointerPx / pxPerTick) };
}

const divisions: Partial<Record<GridUnit, number>> = {
    '1/2': 2, '1/3': 3, '1/4': 4, '1/5': 5, '1/6': 6, '1/7': 7, '1/8': 8,
    '1/8t': 12, '1/10': 10, '1/12': 12, '1/14': 14, '1/16': 16, '1/20': 20,
    '1/24': 24, '1/28': 28, '1/32': 32,
};

export function gridTicks(unit: GridUnit, ticksPerBeat: number, ticksPerBar: number, pxPerTick = Infinity, unscaled = false): number | null {
    if (unit === 'none') return null;
    if (unit === 'bar') return ticksPerBar;
    if (unit === 'beat') return ticksPerBeat;
    if (unit === 'adaptive') {
        const candidates = [32, 28, 24, 20, 16, 14, 12, 10, 8, 7, 6, 5, 4, 3, 2];
        const div = candidates.find((value) => ticksPerBeat * 4 / value * pxPerTick >= 25) ?? 2;
        return ticksPerBeat * 4 / div;
    }
    let ticks = ticksPerBeat * 4 / divisions[unit]!;
    if (!unscaled) while (ticks * pxPerTick < 25 && ticks < ticksPerBar) ticks *= 2;
    return ticks;
}

export interface TimelineSnapResult { tick: number; indicatorTick: number | null; target: 'grid' | 'anchor' | null }

/** Magnetic timeline snap. Meaningful anchors win equal-distance ties. */
export function snapTimeline(options: {
    rawTick: number;
    gridUnitTicks: number | null;
    anchorTicks?: readonly number[];
    pxPerTick: number;
    mode: SnapMode;
    invert?: boolean;
    relativeOffsetTick?: number;
    target?: SnapTarget;
}): TimelineSnapResult {
    const { rawTick, pxPerTick, gridUnitTicks, mode, invert = false, relativeOffsetTick = 0, target = 'both' } = options;
    const enabled = (mode === 'magnetic') !== invert;
    if (!enabled) return { tick: rawTick, indicatorTick: null, target: null };
    const grid = target !== 'other' && gridUnitTicks && gridUnitTicks * pxPerTick >= 3
        ? Math.round((rawTick - relativeOffsetTick) / gridUnitTicks) * gridUnitTicks + relativeOffsetTick
        : null;
    const anchor = target !== 'grid' ? (options.anchorTicks ?? []).reduce<number | null>((best, value) => best === null || Math.abs(value - rawTick) < Math.abs(best - rawTick) ? value : best, null) : null;
    const gridDistance = grid === null ? Infinity : Math.abs(grid - rawTick) * pxPerTick;
    const anchorDistance = anchor === null ? Infinity : Math.abs(anchor - rawTick) * pxPerTick;
    const useAnchor = anchorDistance <= 18 && anchorDistance <= gridDistance;
    const useGrid = gridDistance <= 12;
    const tick = useAnchor ? anchor! : useGrid ? grid! : rawTick;
    return { tick, indicatorTick: Math.abs(tick - rawTick) * pxPerTick >= 1 ? tick : null, target: useAnchor ? 'anchor' : useGrid ? 'grid' : null };
}

interface EditingContextState {
    snapMode: SnapMode;
    snapTarget: SnapTarget;
    gridUnit: GridUnit;
    gridBeforeInternal: GridUnit;
    editPoint: 'mouse' | 'playhead' | 'marker';
    editMode: EditMode;
    rippleScope: RippleScope;
    drawLength: GridUnit;
    drawVelocity: number;
    drawChannel: number;
    quantizeGrid: GridUnit;
    quantizeStrength: number;
    quantizeSwing: number;
    quantizeThreshold: number;
    quantizeSnapStart: boolean;
    quantizeSnapEnd: boolean;
    overlapPolicy: NoteOverlapPolicy;
    selectLastDrawnNoteOnly: boolean;
    stepEntry: StepEntryState;
    nudgeAmount: GridUnit;
    timeDomain: 'beats' | 'samples';
    /** Clipboard contents live in clipboardStore; this field remains only as a migration seam. */
    clipboard: never[];
    enteredTrackId: string | null;
    enteredClipId: string | null;
    lastPointerTick: number | null;
    selectionHistoryBySurface: Record<SurfaceId, SurfaceSelectionHistory>;
    dragActive: boolean;
    activeClipDragIds: string[];
    clipDragPreview: ClipDragPreview | null;
    snapIndicatorTick: number | null;
    followPlayhead: boolean;
    followEdits: boolean;
    moveAutomationWithClips: boolean;
    viewports: Record<SurfaceId, SurfaceViewport>;
    setGridUnit: (gridUnit: GridUnit) => void;
    toggleSnap: () => void;
    setSnapTarget: (target: SnapTarget) => void;
    setEditMode: (mode: EditMode) => void;
    setDragActive: (active: boolean) => void;
    setActiveClipDragIds: (ids: string[]) => void;
    setClipDragPreview: (preview: ClipDragPreview | null) => void;
    setSnapIndicatorTick: (tick: number | null) => void;
    setSelection: (surface: SurfaceId, selection: Partial<ObjectSelection>) => void;
    clearSelection: (surface: SurfaceId) => void;
    beginSelectionOp: (surface: SurfaceId) => void;
    commitSelectionOp: (surface: SurfaceId) => void;
    abortSelectionOp: (surface: SurfaceId) => void;
    beginSelectionOpHistory: (surface?: SurfaceId) => void;
    undoSelection: (surface: SurfaceId) => void;
    redoSelection: (surface: SurfaceId) => void;
    setViewport: (surface: SurfaceId, patch: Partial<SurfaceViewport>) => void;
    zoomAt: (surface: SurfaceId, pointerPx: number, factor: number, ticksPerBar: number) => void;
    setQuantize: (patch: Partial<Pick<EditingContextState, 'quantizeGrid' | 'quantizeStrength' | 'quantizeSwing' | 'quantizeThreshold' | 'quantizeSnapStart' | 'quantizeSnapEnd'>>) => void;
    setStepEntry: (patch: Partial<StepEntryState>) => void;
}

export const useEditingContextStore = create<EditingContextState>((set) => ({
    snapMode: 'magnetic',
    snapTarget: 'grid',
    gridUnit: 'adaptive',
    gridBeforeInternal: 'adaptive',
    editPoint: 'playhead',
    editMode: 'slide',
    rippleScope: 'selected',
    drawLength: '1/16',
    drawVelocity: 96,
    drawChannel: 1,
    quantizeGrid: '1/16',
    quantizeStrength: 100,
    quantizeSwing: 0,
    quantizeThreshold: 0,
    quantizeSnapStart: true,
    quantizeSnapEnd: false,
    overlapPolicy: 'truncate-existing',
    selectLastDrawnNoteOnly: true,
    stepEntry: { trackId: null, positionTick: 0, length: '1/16', velocity: 96, channel: 1, octave: 4, chordMode: false, triplet: false, dotted: false, sustain: false, pitch: 60 },
    nudgeAmount: '1/16',
    timeDomain: 'beats',
    clipboard: [],
    enteredTrackId: null,
    enteredClipId: null,
    lastPointerTick: null,
    selectionHistoryBySurface: {
        canvas: { entries: [emptySelection()], index: 0, depth: 0, before: null },
        arrangement: { entries: [emptySelection()], index: 0, depth: 0, before: null },
        pianoroll: { entries: [emptySelection()], index: 0, depth: 0, before: null },
    },
    dragActive: false,
    activeClipDragIds: [],
    clipDragPreview: null,
    snapIndicatorTick: null,
    followPlayhead: true,
    followEdits: false,
    moveAutomationWithClips: true,
    viewports: { canvas: makeViewport(), arrangement: makeViewport(), pianoroll: makeViewport() },
    setGridUnit: (gridUnit) => set({ gridUnit }),
    toggleSnap: () => set((state) => ({ snapMode: state.snapMode === 'magnetic' ? 'off' : 'magnetic' })),
    setSnapTarget: (snapTarget) => set({ snapTarget }),
    setEditMode: (editMode) => set({ editMode }),
    setDragActive: (dragActive) => set({ dragActive }),
    setActiveClipDragIds: (activeClipDragIds) => set({ activeClipDragIds }),
    setClipDragPreview: (clipDragPreview) => set({ clipDragPreview }),
    setSnapIndicatorTick: (snapIndicatorTick) => set({ snapIndicatorTick }),
    setSelection: (surface, patch) => set((state) => {
        const current = state.viewports[surface].selection;
        const hasObjects = Boolean((patch.clipIds?.length ?? 0) || (patch.noteIds?.length ?? 0) || (patch.automationPointIds?.length ?? 0));
        const selection = { ...current, ...patch };
        if (patch.timeRange) {
            selection.clipIds = [];
            selection.noteIds = [];
            selection.automationPointIds = [];
            selection.sectionIds = [];
        } else if (hasObjects) selection.timeRange = null;
        return { viewports: { ...state.viewports, [surface]: { ...state.viewports[surface], selection } } };
    }),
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
    setQuantize: (patch) => set(patch),
    setStepEntry: (patch) => set((state) => ({ stepEntry: { ...state.stepEntry, ...patch } })),
}));
