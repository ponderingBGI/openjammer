/**
 * The recording region is empty at rest. It rendered "Recording stopped" in an
 * ASSERTIVE region, so opening the timeline on a song that had never recorded
 * interrupted a screen-reader user with a false event, and a real stop could
 * never announce: the words were already there.
 */

import { act, cleanup, render, waitFor } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { ArrangementSurface } from '../ArrangementSurface';
import { useArrangementStore } from '../../../store/arrangementStore';
import { useHistoryStore } from '../../../store/historyStore';
import { useUiViewStore } from '../../../store/uiViewStore';
import { buildPaperSketch } from '../../../song/songs/paperSketch';

beforeAll(() => {
    class TestPointerEvent extends MouseEvent {
        pointerId: number;
        constructor(type: string, init: PointerEventInit = {}) { super(type, init); this.pointerId = init.pointerId ?? 0; }
    }
    vi.stubGlobal('PointerEvent', TestPointerEvent);
    class TestResizeObserver {
        observe() {}
        disconnect() {}
    }
    vi.stubGlobal('ResizeObserver', TestResizeObserver);
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
    HTMLElement.prototype.setPointerCapture = vi.fn();
});

afterEach(cleanup);

function mountSong() {
    useArrangementStore.getState().setArrangement(buildPaperSketch());
    useHistoryStore.getState().clear();
    useUiViewStore.getState().setSurface('arrangement');
    return render(<ArrangementSurface active songNodeId="song-1" />);
}

describe('the recording live region is empty at rest', () => {
    it('says nothing on a document that has never recorded', () => {
        const { container } = mountSong();
        const region = container.querySelector('.arrangement-record-live')!;
        expect(region.textContent).toBe('');
        // A status, not an alert: a take starting is not worth cutting across
        // whatever the player is having read to them.
        expect(region.getAttribute('aria-live')).toBe('polite');
    });

    it('writes only on a transition, and says the transition it saw', async () => {
        const { container } = mountSong();
        const region = () => container.querySelector('.arrangement-record-live')!;

        act(() => { useArrangementStore.setState({ isRecording: true }); });
        await waitFor(() => expect(region().textContent).toBe('Recording started'));

        act(() => { useArrangementStore.setState({ isRecording: false }); });
        await waitFor(() => expect(region().textContent).toBe('Recording stopped'));
    });
});
