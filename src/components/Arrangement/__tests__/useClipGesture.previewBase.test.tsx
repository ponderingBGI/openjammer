import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Arrangement, ArrangementClip } from '../../../song/types';
import { useArrangementStore } from '../../../store/arrangementStore';
import { useEditingContextStore } from '../../../store/editingContextStore';
import { useHistoryStore } from '../../../store/historyStore';
import { useClipGesture } from '../useClipGesture';

const CLIP: ArrangementClip = { id: 'clip-1', sourceId: 'source-1', startTick: 1_000, lengthTick: 480, sourceStart: 200 };
const ARRANGEMENT: Arrangement = {
    name: 'Gesture base', tempoBpm: 120, ppq: 960,
    sources: { 'source-1': { id: 'source-1', kind: 'midi', name: 'Source', notes: [], lengthTick: 2_000 } },
    graph: { nodes: [], connections: [] },
    tracks: [{ id: 'track-1', ref: 'track-1', clips: [CLIP] }],
};

function Harness() {
    const gesture = useClipGesture(CLIP, 'track-1', 1, 200, 56, () => undefined);
    return <div data-track-id="track-1"><button aria-label="clip" onPointerDown={gesture.onPointerDown} onPointerCancel={gesture.onPointerCancel}>clip</button></div>;
}

const currentClip = () => useArrangementStore.getState().arrangement!.tracks[0]!.clips[0]!;

beforeAll(() => {
    class TestPointerEvent extends MouseEvent {
        pointerId: number;
        constructor(type: string, init: PointerEventInit = {}) { super(type, init); this.pointerId = init.pointerId ?? 0; }
    }
    vi.stubGlobal('PointerEvent', TestPointerEvent);
});

beforeEach(() => {
    useArrangementStore.getState().setArrangement(structuredClone(ARRANGEMENT));
    useHistoryStore.getState().clear();
    useEditingContextStore.setState({ snapMode: 'off' });
    HTMLElement.prototype.setPointerCapture = vi.fn();
    Object.defineProperty(document, 'elementFromPoint', { configurable: true, value: vi.fn(() => screen.getByLabelText('clip').parentElement) });
});

afterEach(() => {
    cleanup();
    useArrangementStore.getState().abortGesture();
});

describe('useClipGesture gesture base', () => {
    it('does not compound 25 pointermove reports at the same coordinate', () => {
        render(<Harness />);
        const clip = screen.getByLabelText('clip');
        fireEvent.pointerDown(clip, { button: 0, pointerId: 1, clientX: 50, clientY: 50 });
        fireEvent.pointerMove(window, { pointerId: 1, clientX: 150, clientY: 50 });
        for (let index = 0; index < 24; index++) fireEvent.pointerMove(window, { pointerId: 1, clientX: 150, clientY: 50 });
        fireEvent.pointerUp(window, { pointerId: 1, clientX: 150, clientY: 50 });
        expect(currentClip().startTick).toBe(1_100);
    });

    it('maps +100 px to +100 ticks and commits one undoable history entry', () => {
        render(<Harness />);
        const clip = screen.getByLabelText('clip');
        fireEvent.pointerDown(clip, { button: 0, pointerId: 2, clientX: 50, clientY: 50 });
        for (let index = 0; index < 10; index++) fireEvent.pointerMove(window, { pointerId: 2, clientX: 150, clientY: 50 });
        fireEvent.pointerUp(window, { pointerId: 2, clientX: 150, clientY: 50 });
        expect(currentClip().startTick).toBe(1_100);
        expect(useHistoryStore.getState().cursor).toBe(1);
        act(() => useArrangementStore.getState().undo());
        expect(currentClip().startTick).toBe(1_000);
    });

    it('computes repeated slip previews from the pointerdown source window', () => {
        render(<Harness />);
        const clip = screen.getByLabelText('clip');
        fireEvent.pointerDown(clip, { button: 0, pointerId: 3, clientX: 50, clientY: 50, ctrlKey: true, shiftKey: true });
        fireEvent.pointerMove(window, { pointerId: 3, clientX: 150, clientY: 50, ctrlKey: true, shiftKey: true });
        for (let index = 0; index < 24; index++) fireEvent.pointerMove(window, { pointerId: 3, clientX: 150, clientY: 50, ctrlKey: true, shiftKey: true });
        fireEvent.pointerUp(window, { pointerId: 3, clientX: 150, clientY: 50 });
        expect(currentClip().sourceStart).toBe(300);
    });
});

describe('a clip let go below the last lane', () => {
    /** The pointer's height: over the lane, or below all of them. */
    const LANE = 50;
    const BELOW = 300;
    const tracks = () => useArrangementStore.getState().arrangement!.tracks;

    function pull(to: number[], init: PointerEventInit = {}): void {
        render(<div className="arrangement-scroll" data-testid="scroll"><div className="arrangement-lanes" data-testid="lanes"><Harness /></div></div>);
        screen.getByTestId('lanes').getBoundingClientRect = () => new DOMRect(0, 0, 800, 100);
        vi.mocked(document.elementFromPoint).mockImplementation((_, y) => (y > 100 ? screen.getByTestId('scroll') : screen.getByLabelText('clip')));
        const at = (clientY: number) => ({ pointerId: 4, clientX: 150, clientY, ...init });
        fireEvent.pointerDown(screen.getByLabelText('clip'), { button: 0, pointerId: 4, clientX: 50, clientY: LANE, ...init });
        for (const y of to) fireEvent.pointerMove(window, at(y));
        fireEvent.pointerUp(window, at(to.at(-1)!));
    }

    it('gets a track of its own, taken from the one it was on, as one step of undo', () => {
        pull([LANE, BELOW]);
        const [was, own] = tracks();
        expect(tracks()).toHaveLength(2);
        expect(was!.clips).toEqual([]);
        expect(own).toMatchObject({ beside: 'track-1', clips: [{ id: 'clip-1', startTick: 1_100 }] });
        act(() => useArrangementStore.getState().undo());
        expect(tracks()).toEqual(ARRANGEMENT.tracks);
    });

    it('leaves a copy there, chosen, and the clip where it was', () => {
        pull([LANE, BELOW], { altKey: true });
        const [was, own] = tracks();
        expect(was!.clips).toEqual([CLIP]);
        expect(own!.clips).toMatchObject([{ startTick: 1_100, sourceStart: 200 }]);
        expect(useEditingContextStore.getState().viewports.arrangement.selection.clipIds).toEqual([own!.clips[0]!.id]);
    });

    it.each([['the clip', {}], ['a copy', { altKey: true }]])('makes no track when %s goes back up before it is let go', (_, init) => {
        pull([LANE, BELOW, LANE], init);
        expect(tracks()).toHaveLength(1);
        expect(tracks()[0]!.clips).toHaveLength('altKey' in init ? 2 : 1);
    });
});
