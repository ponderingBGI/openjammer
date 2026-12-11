import { getHintState } from '@openjammer/oj-ui';
import { act, cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildPaperSketch } from '../../../song/songs/paperSketch';
import { useArrangementStore } from '../../../store/arrangementStore';
import { useHistoryStore } from '../../../store/historyStore';
import { AutomationLaneView } from '../AutomationLaneView';
import shipped from '../../../core/__tests__/fixtures/kinds.json';
import { applyOp, cloneDoc, docFromLines, parseOp, type Kind } from '../../../core/protocol';
import { coreTrackParams } from '../../../core/coreAutomation';
import { setTrackParamSource, trackParamsChanged } from '../../../song/automation';
import { normalizeArrangement } from '../../../song/normalize';
import type { Arrangement, AutomationLane } from '../../../song/types';
import { _resetCoreModeForTests } from '../../../core/coreSwitch';

/** What a control says on hover, through the one hint system: its hint, then its explain words. */
function hoverHint(element: Element): string {
    fireEvent.pointerEnter(element, { pointerType: 'mouse' });
    const target = getHintState().target;
    return [target?.hint, target?.explain].filter(Boolean).join(' ');
}

beforeAll(() => {
    class TestPointerEvent extends MouseEvent {
        pointerId: number;
        constructor(type: string, init: PointerEventInit = {}) { super(type, init); this.pointerId = init.pointerId ?? 0; }
    }
    vi.stubGlobal('PointerEvent', TestPointerEvent);
    HTMLElement.prototype.setPointerCapture = vi.fn();
});

afterEach(cleanup);

describe('AutomationLaneView gestures', () => {
    beforeEach(() => {
        useArrangementStore.getState().setArrangement(buildPaperSketch());
        useHistoryStore.getState().clear();
    });

    function renderLane() {
        const arrangement = useArrangementStore.getState().arrangement!;
        const track = arrangement.tracks.find((item) => item.automation?.some((lane) => lane.id))!;
        const lane = track.automation!.find((item) => item.id)!;
        const view = render(<AutomationLaneView arrangement={arrangement} track={track} lane={lane} pxPerTick={0.05} />);
        const field = view.container.querySelector<HTMLElement>('.arrangement-automation__field')!;
        field.getBoundingClientRect = () => ({ x: 0, y: 0, left: 0, top: 0, right: 1200, bottom: 96, width: 1200, height: 96, toJSON: () => ({}) });
        return { ...view, laneId: lane.id!, field };
    }

    const lanePoints = (laneId: string) => useArrangementStore.getState().arrangement!.tracks.flatMap((track) => track.automation ?? []).find((lane) => lane.id === laneId)!.points;

    it('adds a point on double-click as one undo entry', () => {
        const { field, laneId } = renderLane();
        const before = lanePoints(laneId).length;
        fireEvent.doubleClick(field, { clientX: 350, clientY: 40 });
        expect(lanePoints(laneId)).toHaveLength(before + 1);
        expect(useHistoryStore.getState().cursor).toBe(1);
    });

    it('commits a point drag once and Escape restores an in-flight drag', () => {
        const { container, laneId } = renderLane();
        const point = container.querySelector<HTMLElement>('.arrangement-automation__point')!;
        const before = structuredClone(lanePoints(laneId));
        fireEvent.pointerDown(point, { button: 0, pointerId: 201, clientX: 100, clientY: 40 });
        fireEvent.pointerMove(window, { pointerId: 201, clientX: 140, clientY: 30 });
        fireEvent.pointerUp(window, { pointerId: 201, clientX: 140, clientY: 30 });
        expect(useHistoryStore.getState().cursor).toBe(1);
        const committed = structuredClone(lanePoints(laneId));
        expect(committed).not.toEqual(before);

        const movedPoint = container.querySelector<HTMLElement>('.arrangement-automation__point')!;
        fireEvent.pointerDown(movedPoint, { button: 0, pointerId: 202, clientX: 140, clientY: 30 });
        fireEvent.pointerMove(window, { pointerId: 202, clientX: 180, clientY: 60 });
        fireEvent.keyDown(window, { key: 'Escape' });
        expect(lanePoints(laneId)).toEqual(committed);
        expect(useHistoryStore.getState().cursor).toBe(1);
    });

    it('uses a Shift-drag range adjustment as one setAutomationRange entry', () => {
        const { container, field, laneId } = renderLane();
        fireEvent.pointerDown(field, { button: 0, pointerId: 203, clientX: 1, clientY: 40, shiftKey: true });
        fireEvent.pointerMove(window, { pointerId: 203, clientX: 600, clientY: 40, shiftKey: true });
        fireEvent.pointerUp(window, { pointerId: 203, clientX: 600, clientY: 40, shiftKey: true });
        const range = container.querySelector<HTMLElement>('.arrangement-automation__range')!;
        expect(range).not.toBeNull();
        const before = structuredClone(lanePoints(laneId));
        fireEvent.pointerDown(range, { button: 0, pointerId: 204, clientX: 300, clientY: 50 });
        fireEvent.pointerMove(window, { pointerId: 204, clientX: 300, clientY: 30 });
        fireEvent.pointerUp(window, { pointerId: 204, clientX: 300, clientY: 30 });
        expect(lanePoints(laneId)).not.toEqual(before);
        expect(useHistoryStore.getState().cursor).toBe(1);
    });
});

describe('AutomationLaneView on the core', () => {
    const KINDS = new Map((shipped as Kind[]).map((kind) => [kind.id, kind]));
    const PATCH = docFromLines([
        'node lead timeline.track',
        'node lead-voice audio.poly',
        'node lead-lp audio.lowpass',
        'node lead-out audio.out',
        'node lfo audio.saw',
        'wire lead.notes -> lead-voice.notes',
        'wire lead-voice.audio -> lead-lp.audio',
        'wire lead-lp.audio -> lead-out.audio',
        'wire lfo.audio -> lead-out.volume',
    ]);
    const song = (lanes: AutomationLane[]): Arrangement => normalizeArrangement({
        name: 'Core', tempoBpm: 120, ppq: 960, timeSignature: [4, 4], graph: { nodes: [], connections: [] },
        tracks: [{ id: 'lead', name: 'Lead', ref: 'lead-voice', clips: [], automation: lanes }],
    });

    beforeEach(() => {
        setTrackParamSource((_arr, track) => coreTrackParams(PATCH, KINDS, track));
        useHistoryStore.getState().clear();
    });
    afterEach(() => setTrackParamSource(null));

    function renderLane(lane: AutomationLane) {
        useArrangementStore.getState().setArrangement(song([lane]));
        const arrangement = useArrangementStore.getState().arrangement!;
        const track = arrangement.tracks[0]!;
        return render(<AutomationLaneView arrangement={arrangement} track={track} lane={track.automation![0]!} pxPerTick={0.05} />);
    }

    it('draws a lane of a node\'s input with its points as grips, and says nothing while it plays', () => {
        const view = renderLane({ id: 'cut', ref: 'lead-lp.cutoff', param: 0, state: 'Play', interp: 'Linear', points: [{ tick: 0, value: 100 }, { tick: 960, value: 8000 }] });
        expect(view.container.querySelectorAll('button.arrangement-automation__point')).toHaveLength(2);
        expect(view.container.querySelector('.arrangement-automation__status')).toBeNull();
        expect(view.container.querySelector('.arrangement-automation__field')!.classList.contains('is-off')).toBe(false);
        // The inputs the track's sound reaches are what the lane can be set to move.
        expect(view.container.textContent).toContain('cutoff');
    });

    it('shows an Off lane by its switch and a dashed line, with no pill to read', () => {
        const view = renderLane({ id: 'cut', ref: 'lead-lp.cutoff', param: 0, state: 'Off', points: [{ tick: 0, value: 100 }] });
        expect(view.container.querySelector('.arrangement-automation__status')).toBeNull();
        expect(view.container.querySelector('.arrangement-automation__field')!.classList.contains('is-off')).toBe(true);
        expect(view.getByRole('tab', { name: 'Off' }).getAttribute('aria-selected')).toBe('true');
    });

    it('says Wired on a pill in the lane\'s header, where its value would be, and why in its hover hint', () => {
        const view = renderLane({ id: 'vol', ref: 'lead-out.volume', param: 0, state: 'Play', points: [{ tick: 0, value: 0.5 }] });
        const pill = view.container.querySelector('.arrangement-automation__status')!;
        expect(pill.textContent).toBe('Wired');
        expect(hoverHint(pill)).toBe('Wired: the wire wins, so this lane is not heard');
        // In the header, which stays in view however far the song scrolls; not on the lane's field.
        expect(pill.closest('.arrangement-automation__header')).not.toBeNull();
        expect(view.container.querySelector('.arrangement-automation__field .arrangement-automation__status')).toBeNull();
        expect(view.container.querySelector('.arrangement-automation__value')).toBeNull();
        // A double-click on it draws no point.
        fireEvent.doubleClick(pill, { clientX: 20, clientY: 20 });
        expect(useHistoryStore.getState().cursor).toBe(0);
        expect(useArrangementStore.getState().arrangement!.tracks[0]!.automation![0]!.points).toHaveLength(1);
    });

    it('reads what it can move again when the patch is rewired, with the same arrangement', () => {
        const patch = cloneDoc(PATCH);
        setTrackParamSource((_arr, track) => coreTrackParams(patch, KINDS, track));
        const view = renderLane({ id: 'cut', ref: 'lead-lp.cutoff', param: 0, state: 'Play', points: [{ tick: 0, value: 100 }] });
        const offered = () => [...view.container.querySelectorAll('option')].map((o) => o.getAttribute('value'));
        expect(offered()).toContain('lead-voice.level:0');
        expect(view.container.querySelector('.arrangement-automation__status')).toBeNull();
        // Something is wired into the voice's level and the filter's cutoff: the menu drops the one, the lane says the wire wins.
        act(() => {
            applyOp(patch, parseOp('wire lfo.audio -> lead-voice.level')!);
            applyOp(patch, parseOp('wire lfo.audio -> lead-lp.cutoff')!);
            trackParamsChanged();
        });
        expect(offered()).not.toContain('lead-voice.level:0');
        expect(view.container.querySelector('.arrangement-automation__status')!.textContent).toBe('Wired');
        // Unwired again: offered again, and heard.
        act(() => {
            applyOp(patch, parseOp('unwire lead-voice.level')!);
            applyOp(patch, parseOp('unwire lead-lp.cutoff')!);
            trackParamsChanged();
        });
        expect(offered()).toContain('lead-voice.level:0');
        expect(view.container.querySelector('.arrangement-automation__status')).toBeNull();
    });

    it('a lane naming a control the patch lacks shows its curve, a No target pill, and picks one', () => {
        _resetCoreModeForTests(true);
        try {
            const view = renderLane({ id: 'old', ref: 'lpfChords', param: 1, state: 'Play', points: [{ tick: 0, value: 900 }, { tick: 960, value: 3400 }] });
            const pill = view.container.querySelector('.arrangement-automation__status')!;
            expect(pill.textContent).toBe('No target');
            expect(pill.closest('.arrangement-automation__header')).not.toBeNull();
            expect(pill.getAttribute('title')).toBeNull();
            expect(hoverHint(pill)).toContain('Pick one');
            expect(view.container.querySelectorAll('button.arrangement-automation__point')).toHaveLength(2);
            const picker = view.getByRole('combobox', { name: 'Parameter for Lead automation' }) as HTMLSelectElement;
            expect(picker.value).toBe('');
            fireEvent.change(picker, { target: { value: 'lead-lp.cutoff:0' } });
            const lane = useArrangementStore.getState().arrangement!.tracks[0]!.automation![0]!;
            expect([lane.ref, lane.param]).toEqual(['lead-lp.cutoff', 0]);
            expect(useHistoryStore.getState().cursor).toBe(1);
        } finally {
            _resetCoreModeForTests(undefined);
        }
    });

    it('moves a point as one step of undo, through the arrangement the core\'s song follows', () => {
        const view = renderLane({ id: 'cut', ref: 'lead-lp.cutoff', param: 0, state: 'Play', interp: 'Linear', points: [{ tick: 0, value: 100 }, { tick: 960, value: 8000 }] });
        const field = view.container.querySelector<HTMLElement>('.arrangement-automation__field')!;
        field.getBoundingClientRect = () => ({ x: 0, y: 0, left: 0, top: 0, right: 1200, bottom: 96, width: 1200, height: 96, toJSON: () => ({}) });
        const point = view.container.querySelectorAll<HTMLElement>('.arrangement-automation__point')[1]!;
        fireEvent.pointerDown(point, { button: 0, pointerId: 301, clientX: 48, clientY: 10 });
        fireEvent.pointerMove(window, { pointerId: 301, clientX: 60, clientY: 30 });
        fireEvent.pointerMove(window, { pointerId: 301, clientX: 72, clientY: 48 });
        fireEvent.pointerUp(window, { pointerId: 301, clientX: 72, clientY: 48 });
        expect(useHistoryStore.getState().cursor).toBe(1);
        const moved = useArrangementStore.getState().arrangement!.tracks[0]!.automation![0]!.points;
        expect(moved[1]!.tick).toBeGreaterThan(960);
        expect(moved[1]!.value).toBeLessThan(8000);
        expect(moved[1]!.value).toBeGreaterThanOrEqual(20);
    });
});
