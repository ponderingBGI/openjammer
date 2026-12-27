/** The whole song at the foot of the timeline, and its frame in the hand. */

import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { emptySong } from '../../../song/emptySong';
import type { Arrangement } from '../../../song/types';
import { useEditingContextStore } from '../../../store/editingContextStore';
import { SongStrip } from '../SongStrip';
import type { TimeView } from '../useTimelineView';

const BAR = 3840;
const BARS = 100;
const FIELD = 1000;
const song: Arrangement = {
    ...emptySong(),
    tracks: [
        { id: 'a', ref: 'keys', clips: [{ id: 'one', sourceId: 'x', startTick: 0, lengthTick: 10 * BAR }, { id: 'two', sourceId: 'x', startTick: 20 * BAR, lengthTick: 10 * BAR }] },
        { id: 'b', ref: 'bass', mute: true, clips: [{ id: 'three', sourceId: 'x', startTick: 90 * BAR, lengthTick: 10 * BAR }] },
        { id: 'c', ref: 'none', clips: [] },
    ],
};
afterEach(cleanup);

/** Ten bars of a hundred are seen, from bar `at` on: a bar is 10 px of the strip. */
function strip(at = 20, bars = 10) {
    const goTo = vi.fn<(view: TimeView) => void>();
    const showNow = vi.fn<(view: TimeView) => void>();
    useEditingContextStore.getState().setViewport('arrangement', { leftTick: at * BAR, pxPerTick: FIELD / (bars * BAR) });
    render(<SongStrip arrangement={song} lengthTicks={BARS * BAR} field={FIELD} left={148} hasClips goTo={goTo} showNow={showNow} />);
    const last = () => {
        const { leftTick, pxPerTick } = showNow.mock.lastCall![0];
        return { from: Math.round(leftTick / BAR * 100) / 100, bars: Math.round(FIELD / pxPerTick / BAR * 100) / 100 };
    };
    return { it: screen.getByRole('scrollbar'), goTo, showNow, last };
}
function drag(it: Element, from: number, to: number, end: 'pointerUp' | 'none' = 'pointerUp') {
    fireEvent.pointerDown(it, { button: 0, pointerId: 1, clientX: from });
    fireEvent.pointerMove(window, { pointerId: 1, clientX: to });
    if (end === 'pointerUp') fireEvent.pointerUp(window, { pointerId: 1, clientX: to });
}

describe('the whole song in a strip', () => {
    it('has every track with clips, in its own row', () => {
        const { it: root } = strip();
        const paths = [...root.querySelectorAll('path')];
        expect(paths).toHaveLength(2);
        expect(paths[0]!.getAttribute('d')!.match(/M/g)).toHaveLength(2);
        expect(paths[1]!.getAttribute('d')).toContain(`M${90 * BAR} 1.15`);
        expect(paths[1]!.getAttribute('opacity')).toBe('0.3');
    });

    it('is pulled along by its frame, as far as the song goes', () => {
        const { it: root, last } = strip();
        drag(root, 250, 450);
        expect(last()).toEqual({ from: 40, bars: 10 });
        drag(root, 250, 5000);
        expect(last()).toEqual({ from: 90, bars: 10 });
        drag(root, 250, -5000);
        expect(last()).toEqual({ from: 0, bars: 10 });
    });

    it('shows more or less of the song by the ends of its frame', () => {
        const { it: root, last } = strip();
        drag(root, 299, 399);
        expect(last()).toEqual({ from: 20, bars: 20 });
        drag(root, 201, 151);
        expect(last()).toEqual({ from: 15, bars: 15 });
        // Not further than the song's beginning.
        drag(root, 201, -900);
        expect(last()).toEqual({ from: 0, bars: 30 });
    });

    it('pressed beside its frame goes there, and Escape goes back', () => {
        act(() => useEditingContextStore.setState({ followPlayhead: true }));
        const { it: root, goTo, last } = strip();
        fireEvent.pointerDown(root, { button: 0, pointerId: 1, clientX: 700 });
        expect(goTo.mock.lastCall![0].leftTick / BAR).toBeCloseTo(65);
        expect(useEditingContextStore.getState().followPlayhead).toBe(false);
        fireEvent.pointerMove(window, { pointerId: 1, clientX: 750 });
        expect(last()).toEqual({ from: 70, bars: 10 });
        fireEvent.keyDown(window, { key: 'Escape' });
        expect(goTo.mock.lastCall![0].leftTick / BAR).toBeCloseTo(20);
    });
});
