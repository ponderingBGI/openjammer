/** Play starts where you point: a press in a lane, on a clip or along a stretch, and what is pasted after it. */

import { act, cleanup, fireEvent } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { setSongTransportDriver, useArrangementStore } from '../../../store/arrangementStore';
import { useClipboardStore } from '../../../store/clipboardStore';
import { useEditingContextStore } from '../../../store/editingContextStore';
import { useTrackLaneViewStore } from '../../../store/trackLaneViewStore';
import { chosen, click, drag, goInside, press, pxPerTick, SONG, stubBrowser } from '../../PianoRoll/__tests__/inside';

const BAR = 3840;
const HEADER = 148;
const seek = vi.fn();
const store = () => useArrangementStore.getState();
const starts = (track = 0) => store().arrangement!.tracks[track]!.clips.map((clip) => clip.startTick / BAR);
/** Two presses are quick unless one waits. */
let now = 0;
const later = () => { now += 5000; };
/** The song's own clock: it takes its time to say that the playhead is there. */
const arrives = () => act(() => useArrangementStore.setState(({ playOriginTick }) => ({ playheadTick: playOriginTick, transportPending: null, pendingSeekSample: null })));

const lane = () => document.querySelector<HTMLElement>('[data-track-id="bass"] .arrangement-lane')!;
const clip = (id: string) => document.querySelector<HTMLElement>(`[data-clip-id="${id}"]`)!;
/** A place in the lane, and one on a clip, whose box begins at 0. */
const at = (bar: number) => ({ clientX: HEADER + bar * BAR * pxPerTick(), clientY: 60 });
const on = (bars: number) => ({ clientX: bars * BAR * pxPerTick(), clientY: 40 });

beforeAll(stubBrowser);
beforeEach(() => {
    setSongTransportDriver({ play: vi.fn(), pause: vi.fn(), seek, loop: vi.fn(), lacks: () => '' });
    goInside();
    act(() => useTrackLaneViewStore.getState().leaveClip());
    act(() => {
        useArrangementStore.setState({ playheadTick: 0, playOriginTick: 0, transportPending: null, pendingSeekSample: null });
        useEditingContextStore.getState().setViewport('arrangement', { leftTick: 0, pxPerTick: 0.015 });
        useEditingContextStore.getState().clearSelection('arrangement');
        useClipboardStore.setState(useClipboardStore.getInitialState(), true);
    });
    document.elementFromPoint = () => null;
    vi.spyOn(performance, 'now').mockImplementation(() => now);
    later();
    seek.mockClear();
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); setSongTransportDriver(null); });

describe('a press on the timeline', () => {
    it('puts the playhead there: in a lane, on a clip and at the start of a stretch', () => {
        click(lane(), at(9));
        expect(store().playOriginTick).toBe(9 * BAR);
        expect(seek).toHaveBeenLastCalledWith(store().arrangement, 9 * BAR);
        expect(useEditingContextStore.getState().followPlayhead).toBe(true);
        click(clip('line-1'), on(1));
        expect(store().playOriginTick).toBe(2 * BAR);
        expect(chosen().clipIds).toEqual(['line-1']);
        // Drawn from right to left, a stretch begins on the left all the same.
        drag(lane(), at(14), [at(12), at(11)]);
        expect(chosen().timeRange).toMatchObject({ fromTick: 11 * BAR, toTick: 14 * BAR });
        expect(store().playOriginTick).toBe(11 * BAR);
    });

    it('leaves it where it is when the hand does something else', () => {
        drag(clip('line-1'), on(1), [on(2), on(4)]);
        click(clip('line-1'), on(1), { shiftKey: true });
        click(clip('line-1'), on(1), { ctrlKey: true });
        drag(lane(), at(6), [at(9)], { altKey: true });
        drag(lane(), at(6), [at(9)], {}, 'cancel');
        expect(store().playOriginTick).toBe(0);
        expect(seek).not.toHaveBeenCalled();
    });

    it('does not throw a song that plays off: Stop goes there, and a line says so', () => {
        act(() => useArrangementStore.setState({ isPlaying: true, playheadTick: 3 * BAR }));
        click(lane(), at(9));
        expect(seek).not.toHaveBeenCalled();
        expect(store()).toMatchObject({ isPlaying: true, playOriginTick: 9 * BAR });
        expect(document.querySelector<HTMLElement>('.arrangement-origin')!.style.transform).toContain(`${9 * BAR * 0.015}px`);
        act(() => store().stop());
        expect(seek).toHaveBeenCalledWith(store().arrangement, 9 * BAR);
        expect(document.querySelector('.arrangement-origin')).toBeNull();
    });

    it('means something else twice: a new bar, whose start it is, or the way into a clip', () => {
        act(() => store().seek(BAR));
        arrives();
        click(lane(), at(9));
        click(lane(), at(9));
        document.elementFromPoint = () => lane();
        act(() => { fireEvent.dblClick(lane(), at(9)); });
        expect(starts()).toEqual([1, 4, 9]);
        expect(store().playOriginTick).toBe(9 * BAR);
        // Out again, and into a clip that is seen whole: the playhead stays where it was in it.
        act(() => useTrackLaneViewStore.getState().leaveClip());
        act(() => store().seek(BAR));
        arrives();
        later();
        const pressed = on(0.5);
        click(clip('line-1'), pressed);
        click(clip('line-1'), pressed);
        act(() => { fireEvent.dblClick(clip('line-1'), pressed); });
        expect(useTrackLaneViewStore.getState().inside?.clipId).toBe('line-1');
        expect(store().playOriginTick).toBe(BAR);
    });

    it('goes along into a clip too long to be seen whole', () => {
        const long = structuredClone(SONG);
        Object.assign(long.tracks[0]!.clips[0]!, { lengthTick: 80 * BAR, loop: true });
        long.tracks[0]!.clips.length = 1;
        act(() => { store().setArrangement(long); useArrangementStore.setState({ playheadTick: 0, playOriginTick: 0, transportPending: null }); });
        const pressed = on(5);
        click(clip('line-1'), pressed);
        click(clip('line-1'), pressed);
        act(() => { fireEvent.dblClick(clip('line-1'), pressed); });
        expect(store().playOriginTick).toBe(6 * BAR);
        const { leftTick } = useEditingContextStore.getState().viewports.arrangement;
        expect(leftTick).toBeGreaterThan(BAR);
        expect(leftTick).toBeLessThan(6 * BAR);
        // Out, and in again by its key: it opens where the playhead is.
        act(() => useTrackLaneViewStore.getState().leaveClip());
        arrives();
        later();
        press('e');
        expect(useTrackLaneViewStore.getState().inside?.clipId).toBe('line-1');
        expect(store().playOriginTick).toBe(6 * BAR);
        expect(useEditingContextStore.getState().viewports.arrangement.leftTick).toBeCloseTo(leftTick);
    });
});

describe('what is pasted', () => {
    const take = (key: 'c' | 'x') => { click(clip('line-2'), on(0.4)); press(key, { ctrlKey: true }); };
    const paste = () => press('v', { ctrlKey: true });

    it('goes right behind what was copied, as often as one likes', () => {
        take('c');
        paste();
        paste();
        expect(starts()).toEqual([1, 4, 5, 6]);
    });

    it('goes where one points since, also while the song plays', () => {
        take('c');
        later();
        click(lane(), at(9));
        paste();
        paste();
        expect(starts()).toEqual([1, 4, 9, 10]);
        act(() => useArrangementStore.setState({ isPlaying: true, playheadTick: 2 * BAR, transportPending: null }));
        click(lane(), at(14));
        paste();
        expect(starts()).toEqual([1, 4, 9, 10, 14]);
    });

    it('comes back to its place when it was cut', () => {
        take('x');
        expect(starts()).toEqual([1]);
        paste();
        expect(starts()).toEqual([1, 4]);
        paste();
        expect(starts()).toEqual([1, 4, 5]);
    });

    it('goes to a playhead that stood somewhere else all along', () => {
        act(() => store().seek(12 * BAR));
        arrives();
        act(() => useEditingContextStore.getState().setSelection('arrangement', { clipIds: ['line-2'] }));
        press('c', { ctrlKey: true });
        paste();
        expect(starts()).toEqual([1, 4, 12]);
    });
});
