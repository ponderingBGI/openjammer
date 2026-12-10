import { cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildPaperSketch } from '../../../song/songs/paperSketch';
import { useArrangementStore } from '../../../store/arrangementStore';
import { useHistoryStore } from '../../../store/historyStore';
import { AutomationLaneView } from '../AutomationLaneView';
import shipped from '../../../core/__tests__/fixtures/kinds.json';
import { docFromLines, type Kind } from '../../../core/protocol';
import { coreTrackParams } from '../../../core/coreAutomation';
import { setTrackParamSource } from '../../../song/automation';
import { normalizeArrangement } from '../../../song/normalize';
import type { Arrangement, AutomationLane } from '../../../song/types';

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

    it('says Off on a tinted pill, why in its hover hint, and steps its line back', () => {
        const view = renderLane({ id: 'cut', ref: 'lead-lp.cutoff', param: 0, state: 'Off', points: [{ tick: 0, value: 100 }] });
        const pill = view.container.querySelector('.arrangement-automation__status')!;
        expect(pill.classList.contains('oj-status-pill')).toBe(true);
        expect(pill.textContent).toBe('Off');
        expect(pill.getAttribute('title')).toBe('Off: drawn and kept, but not played');
        expect(view.container.querySelector('.arrangement-automation__field')!.classList.contains('is-off')).toBe(true);
    });

    it('says Wired on the pill when the wire wins, and why in its hover hint', () => {
        const view = renderLane({ id: 'vol', ref: 'lead-out.volume', param: 0, state: 'Play', points: [{ tick: 0, value: 0.5 }] });
        const pill = view.container.querySelector('.arrangement-automation__status')!;
        expect(pill.textContent).toBe('Wired');
        expect(pill.getAttribute('title')).toBe('Wired: the wire wins, so this lane is not heard');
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
