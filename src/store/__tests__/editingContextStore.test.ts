import { beforeEach, describe, expect, it } from 'vitest';
import { snapTimeline, useEditingContextStore, zoomAroundPointer } from '../editingContextStore';

describe('editingContextStore zoom', () => {
    beforeEach(() => useEditingContextStore.setState({
        viewports: {
            canvas: useEditingContextStore.getInitialState().viewports.canvas,
            arrangement: { ...useEditingContextStore.getInitialState().viewports.arrangement },
        },
    }));

    it('keeps the tick beneath the pointer invariant', () => {
        const before = { pxPerTick: 0.1, leftTick: 1200 };
        const pointer = 320;
        const anchor = before.leftTick + pointer / before.pxPerTick;
        const after = zoomAroundPointer(before, pointer, 1.5, 3840);
        expect(after.leftTick + pointer / after.pxPerTick).toBeCloseTo(anchor, 8);
    });

    it('clamps horizontal scale to 4 through 4000 pixels per bar', () => {
        expect(zoomAroundPointer({ pxPerTick: 1, leftTick: 0 }, 0, 100, 100).pxPerTick).toBe(40);
        expect(zoomAroundPointer({ pxPerTick: 0.1, leftTick: 0 }, 0, 0.00001, 100).pxPerTick).toBe(0.04);
    });
});

describe('timeline magnetic snap', () => {
    it('takes the grid from anywhere and an anchor from 18 px, with anchors winning ties', () => {
        expect(snapTimeline({ rawTick: 100, anchorTicks: [88], pxPerTick: 1, gridUnitTicks: 224, relativeOffsetTick: 112, mode: 'magnetic' })).toMatchObject({ tick: 88, target: 'anchor', indicatorTick: 88 });
        expect(snapTimeline({ rawTick: 113, anchorTicks: [], pxPerTick: 2, gridUnitTicks: 20, mode: 'magnetic' }).tick).toBe(120);
        expect(snapTimeline({ rawTick: 100, anchorTicks: [118], pxPerTick: 1, gridUnitTicks: null, mode: 'magnetic' }).tick).toBe(118);
    });

    it('disables snap below three pixels per grid unit and inverts live', () => {
        const base = { rawTick: 101, anchorTicks: [], pxPerTick: 1, gridUnitTicks: 2, mode: 'magnetic' as const };
        expect(snapTimeline(base).tick).toBe(101);
        expect(snapTimeline({ ...base, gridUnitTicks: 20, invert: true }).tick).toBe(101);
        expect(snapTimeline({ ...base, gridUnitTicks: 20, mode: 'off', invert: true }).tick).toBe(100);
    });

    it('pins the former clip, note, and ruler inputs to specific hand-computed ticks', () => {
        const clipEdge = snapTimeline({ rawTick: 94, gridUnitTicks: 100, anchorTicks: [], pxPerTick: 1, mode: 'magnetic' });
        const noteTie = snapTimeline({ rawTick: 106, gridUnitTicks: 100, anchorTicks: [112], pxPerTick: 1, mode: 'magnetic' });
        const rulerBelowScale = snapTimeline({ rawTick: 19, gridUnitTicks: 20, anchorTicks: [17], pxPerTick: 0.1, mode: 'magnetic' });
        const noGrid = snapTimeline({ rawTick: 51, gridUnitTicks: null, anchorTicks: [48], pxPerTick: 2, mode: 'magnetic' });
        expect(clipEdge).toMatchObject({ tick: 100, target: 'grid' });
        expect(noteTie).toMatchObject({ tick: 112, target: 'anchor' });
        expect(rulerBelowScale).toMatchObject({ tick: 17, target: 'anchor' });
        expect(noGrid).toMatchObject({ tick: 48, target: 'anchor' });
    });
});

describe('editingContextStore surface selection history', () => {
    it('walks back and forth through what was chosen, the timeline\'s apart from the canvas\'s', () => {
        const context = useEditingContextStore.getState();
        const chosen = (surface: 'arrangement' | 'canvas') => useEditingContextStore.getState().viewports[surface].selection.clipIds;
        for (const surface of ['arrangement', 'canvas'] as const) {
            context.beginSelectionOpHistory(surface);
            context.beginSelectionOp(surface);
            context.setSelection(surface, { clipIds: [`of-${surface}`] });
            context.commitSelectionOp(surface);
        }
        context.undoSelection('arrangement');
        expect(chosen('arrangement')).toEqual([]);
        expect(chosen('canvas')).toEqual(['of-canvas']);
        context.undoSelection('canvas');
        context.redoSelection('arrangement');
        expect(chosen('arrangement')).toEqual(['of-arrangement']);
        expect(chosen('canvas')).toEqual([]);
    });

    it('has one kind of thing chosen at a time: what Delete takes is what was chosen last', () => {
        const context = useEditingContextStore.getState();
        const selection = () => useEditingContextStore.getState().viewports.arrangement.selection;
        context.setSelection('arrangement', { clipIds: ['clip-a'] });
        context.setSelection('arrangement', { noteIds: ['note-a'] });
        expect(selection()).toMatchObject({ clipIds: [], noteIds: ['note-a'] });
        context.setSelection('arrangement', { clipIds: ['clip-b'] });
        expect(selection()).toMatchObject({ clipIds: ['clip-b'], noteIds: [] });
        context.setSelection('arrangement', { trackIds: ['track-a'] });
        expect(selection()).toMatchObject({ clipIds: [], trackIds: ['track-a'] });
        context.setSelection('arrangement', { clipIds: ['clip-b'] });
        expect(selection()).toMatchObject({ clipIds: ['clip-b'], trackIds: [] });
        // Choosing nothing of one kind lets nothing of another go.
        context.setSelection('arrangement', { noteIds: [] });
        expect(selection()).toMatchObject({ clipIds: ['clip-b'], noteIds: [] });
    });

    it('aborts to the exact pre-operation selection', () => {
        const context = useEditingContextStore.getState();
        context.setSelection('arrangement', { clipIds: ['before'] });
        context.beginSelectionOp('arrangement');
        context.setSelection('arrangement', { clipIds: ['preview'] });
        context.abortSelectionOp('arrangement');
        expect(useEditingContextStore.getState().viewports.arrangement.selection.clipIds).toEqual(['before']);
    });
});
