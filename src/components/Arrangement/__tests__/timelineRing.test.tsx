/** The right button on the timeline: the ring of tools on clips and notes, and the view in the hand. */

import { act, cleanup, fireEvent, screen } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Arrangement } from '../../../song/types';
import { useArrangementStore } from '../../../store/arrangementStore';
import { useEditingContextStore } from '../../../store/editingContextStore';
import { useHistoryStore } from '../../../store/historyStore';
import { useTrackLaneViewStore } from '../../../store/trackLaneViewStore';
import { chosen, goInside, noteElement, noteOf, notes, press, pxPerTick, SONG, stubBrowser, undoSteps } from '../../PianoRoll/__tests__/inside';

const WITH_SOUND: Arrangement = {
    ...SONG,
    sources: { ...SONG.sources, rain: { id: 'rain', kind: 'audio', name: 'Rain', assetId: 'ab', frames: 96_000, sampleRate: 48_000, channels: 1 } },
    tracks: [...SONG.tracks, { id: 'sound', ref: 'sound', name: 'Sound', clips: [{ id: 'rain-1', sourceId: 'rain', startTick: 0, lengthTick: 3840 }] }],
};

beforeAll(stubBrowser);
beforeEach(() => {
    vi.useFakeTimers({ toFake: ['requestAnimationFrame', 'cancelAnimationFrame', 'performance', 'setTimeout', 'clearTimeout'] });
    goInside('bass', 'line-1', WITH_SOUND);
});
afterEach(() => { cleanup(); vi.useRealTimers(); });

const outside = () => act(() => { useTrackLaneViewStore.setState(useTrackLaneViewStore.getInitialState(), true); });
const clips = (trackId = 'bass') => useArrangementStore.getState().arrangement!.tracks.find((track) => track.id === trackId)!.clips;
const clipElement = (id: string) => document.querySelector<HTMLElement>(`[data-clip-id="${id}"]`)!;
const ring = () => screen.queryByRole('menu');
const undo = () => act(() => useHistoryStore.getState().undo());

/** Hold the right button at a tick of the song and go this far from there. */
function hold(thing: Element, tick = 0, dx = 0, dy = 0) {
    const at = { clientX: tick * pxPerTick(), clientY: 300 };
    fireEvent.mouseDown(thing, { button: 2, ...at });
    if (dx || dy) fireEvent.mouseMove(ring() ?? window, { clientX: at.clientX + dx, clientY: at.clientY + dy });
    return { clientX: at.clientX + dx, clientY: at.clientY + dy };
}
function flick(thing: Element, tick: number, dx: number, dy: number) {
    const at = hold(thing, tick, dx, dy);
    fireEvent.mouseUp(ring()!, { button: 2, ...at });
}

describe('the ring on a marked part', () => {
    const BAR = 3840;
    const marked = () => document.querySelector('.arrangement-marked')!;
    /** jsdom lays nothing out: the lane begins at 0, and so does the hand's tick. */
    const mark = (from: number, to: number, trackIds = ['bass']) => act(() => {
        useEditingContextStore.getState().setSelection('arrangement', { timeRange: { fromTick: from * BAR, toTick: to * BAR, trackIds } });
    });
    const spans = () => clips().map((clip) => [clip.startTick / BAR, clip.lengthTick / BAR]).sort((a, b) => a[0]! - b[0]!);
    beforeEach(outside);

    it('shows in the song what a tool would do, and puts it back', () => {
        mark(1.25, 2);
        const before = spans();
        const at = hold(marked(), 0, 0, 60);
        expect(ring()).not.toBeNull();
        expect(spans()).not.toEqual(before);
        fireEvent.mouseMove(ring()!, { clientX: at.clientX, clientY: at.clientY - 60 });
        expect(spans()).toEqual(before);
        expect(ring()).not.toBeNull();
        expect(undoSteps()).toBe(0);
    });

    it('does it in one step, to the song as it was', () => {
        mark(1.25, 2);
        const before = spans();
        flick(marked(), 0, 60, 0);
        expect(chosen().timeRange).toMatchObject({ fromTick: 2 * BAR, toTick: 2.75 * BAR });
        expect(undoSteps()).toBe(1);
        undo();
        expect(spans()).toEqual(before);
        expect(chosen().timeRange).toMatchObject({ fromTick: 1.25 * BAR, toTick: 2 * BAR });
    });
});

describe('a flick on a clip', () => {
    beforeEach(outside);

    it('to the right puts another one right behind it, and that one is chosen', () => {
        flick(clipElement('line-1'), 5000, 60, 0);
        expect(clips()).toHaveLength(3);
        const [made] = chosen().clipIds;
        expect(clips().find((clip) => clip.id === made)).toMatchObject({ sourceId: 'line', startTick: 3840 + 7680, lengthTick: 7680 });
        expect(undoSteps()).toBe(1);
        undo();
        expect(clips()).toHaveLength(2);
    });

    it('down removes it, and to the left mutes it and lets it be heard again', () => {
        flick(clipElement('line-1'), 5000, -60, 0);
        expect(clips()[0]!.mute).toBe(true);
        flick(clipElement('line-1'), 5000, -60, 0);
        expect(clips()[0]!.mute).toBeFalsy();
        flick(clipElement('line-1'), 5000, 0, 60);
        expect(clips().map((clip) => clip.id)).toEqual(['line-2']);
    });

    it('up and to the left cuts it where the hand is, on the grid', () => {
        const beat = 960;
        flick(clipElement('line-1'), 3840 + 3 * beat + 5, -44, -44);
        expect(clips().slice(0, 2).map((clip) => [clip.startTick, clip.lengthTick])).toEqual([[3840, 3 * beat], [3840 + 3 * beat, 7680 - 3 * beat]]);
        // The next flick is for one half, whichever it is on.
        flick(clipElement(clips()[0]!.id!), 4000, 0, 60);
        expect(clips().map((clip) => clip.startTick)).toEqual([3840 + 3 * beat, clips()[1]!.startTick]);
    });

    it('up and to the right goes inside', () => {
        flick(clipElement('line-1'), 5000, 44, -44);
        expect(useTrackLaneViewStore.getState().inside).toMatchObject({ trackId: 'bass', clipId: 'line-1' });
    });

    it('is about all that are chosen when it is one of them, else about it alone', () => {
        act(() => useEditingContextStore.getState().setSelection('arrangement', { clipIds: ['line-1', 'beat-1'] }));
        flick(clipElement('beat-1'), 100, 0, 60);
        expect([clips().length, clips('drums').length]).toEqual([1, 0]);
        undo();
        act(() => useEditingContextStore.getState().setSelection('arrangement', { clipIds: ['line-1'] }));
        flick(clipElement('beat-1'), 100, 0, 60);
        expect([clips().length, clips('drums').length]).toEqual([2, 0]);
    });

    it('on the fades that lie over a sound is about that sound, which has no inside', () => {
        const shape = document.querySelector('[data-clip-shape="rain-1"]')!;
        hold(shape, 100);
        expect(chosen().clipIds).toEqual(['rain-1']);
        expect(screen.queryByRole('menuitem', { name: 'Go inside' })).toBeNull();
        expect(screen.getByRole('menuitem', { name: 'Duplicate' })).toBeTruthy();
    });
});

describe('while the button is held', () => {
    beforeEach(outside);

    it('the clip shows how far the second one goes and where it would be cut', () => {
        hold(clipElement('line-1'), 3840 + 1920, 60, 0);
        expect(clipElement('line-1').dataset.wouldBe).toBe('duplicate');
        expect(Number.parseFloat(clipElement('line-1').style.getPropertyValue('--would'))).toBeCloseTo(7680 * pxPerTick());
        const x = (3840 + 1920) * pxPerTick();
        fireEvent.mouseMove(ring()!, { clientX: x - 44, clientY: 300 - 44 });
        expect(clipElement('line-1').dataset.wouldBe).toBe('split');
        expect(Number.parseFloat(clipElement('line-1').style.getPropertyValue('--would'))).toBeCloseTo(1920 * pxPerTick());
        fireEvent.mouseMove(ring()!, { clientX: x, clientY: 300 });
        expect(clipElement('line-1').dataset.wouldBe).toBeUndefined();
        expect(undoSteps()).toBe(0);
    });

    it('a hand that goes on past the ring moves the view, and nothing happens to the clip', () => {
        const view = document.querySelector<HTMLElement>('.arrangement-scroll')!;
        view.scrollLeft = 500;
        const at = hold(clipElement('line-1'), 5000, 60, 0);
        fireEvent.mouseMove(ring()!, { clientX: at.clientX + 100, clientY: 300 });
        fireEvent.mouseMove(window, { clientX: at.clientX + 130, clientY: 300 });
        expect(view.scrollLeft).toBe(470);
        fireEvent.mouseUp(window, { button: 2 });
        fireEvent.mouseMove(window, { clientX: at.clientX + 300, clientY: 300 });
        expect(view.scrollLeft).toBe(470);
        expect(clips()).toHaveLength(2);
    });

    it('from open ground the view goes with the hand at once', () => {
        const view = document.querySelector<HTMLElement>('.arrangement-scroll')!;
        view.scrollLeft = 500;
        hold(document.querySelector('.arrangement-lane')!, 0, 40, 0);
        expect(ring()).toBeNull();
        expect(view.scrollLeft).toBe(460);
    });
});

describe('what is chosen', () => {
    beforeEach(outside);
    const seen = () => {
        const { leftTick, pxPerTick: scale } = useEditingContextStore.getState().viewports.arrangement;
        return { from: leftTick, to: leftTick + 760 / scale };
    };

    it('comes into sight when an edit puts it outside, and again when that is undone', () => {
        act(() => useEditingContextStore.getState().setSelection('arrangement', { clipIds: ['line-1'] }));
        expect(seen().from).toBe(0);
        for (let times = 0; times < 20; times++) press('d', { ctrlKey: true });
        act(() => { vi.advanceTimersByTime(2000); });
        const last = clips().find((clip) => clip.id === chosen().clipIds[0])!;
        expect(last.startTick).toBe(3840 + 20 * 7680);
        expect(seen().from).toBeGreaterThan(3840 + 7680);
        expect(last.startTick).toBeGreaterThanOrEqual(seen().from);
        expect(last.startTick).toBeLessThan(seen().to);
        for (let times = 0; times < 20; times++) undo();
        act(() => { vi.advanceTimersByTime(2000); });
        expect(chosen().clipIds).toEqual(['line-1']);
        expect(seen().from).toBeLessThan(3840 + 7680);
    });

    it('leaves the view where it is while any of it is in sight', () => {
        act(() => useEditingContextStore.getState().setViewport('arrangement', { leftTick: 5000 }));
        act(() => useEditingContextStore.getState().setSelection('arrangement', { clipIds: ['line-1', 'line-2'] }));
        act(() => { vi.advanceTimersByTime(2000); });
        expect(seen().from).toBe(5000);
    });

    it('does not pull the view off the music it follows', () => {
        act(() => { useArrangementStore.setState({ isPlaying: true }); useEditingContextStore.setState({ followPlayhead: true }); });
        act(() => useEditingContextStore.getState().setViewport('arrangement', { leftTick: 100_000 }));
        act(() => useEditingContextStore.getState().setSelection('arrangement', { clipIds: ['line-1'] }));
        act(() => { vi.advanceTimersByTime(2000); });
        expect(seen().from).toBe(100_000);
        act(() => useArrangementStore.setState({ isPlaying: false }));
    });
});

describe('a flick on a note', () => {
    it('to the right puts another right behind it, down removes it', () => {
        flick(noteElement('e'), 3840 + 2000, 60, 0);
        expect(notes()).toHaveLength(4);
        const [made] = chosen().noteIds;
        expect(noteOf(made!)).toMatchObject({ tick: 1920 + 480, pitch: 52, durTick: 480 });
        flick(noteElement('e'), 3840 + 2000, 0, 60);
        expect(notes().map((note) => note.id)).toEqual(['c', 'g', made]);
        expect(clips()).toHaveLength(2);
    });

    it('up and to the left cuts it there', () => {
        flick(noteElement('g'), 3840 + 3840 + 480, -44, -44);
        expect(notes().filter((note) => note.pitch === 55).map((note) => [note.tick, note.durTick])).toEqual([[3840, 480], [4320, 480]]);
    });

    it('down and to the right puts it on the grid, and is there only for a note that is off it', () => {
        hold(noteElement('e'), 3840 + 2000);
        expect(screen.queryByRole('menuitem', { name: 'Onto the grid' })).toBeNull();
        fireEvent.keyDown(ring()!, { key: 'Escape' });
        act(() => { useArrangementStore.getState().apply({ kind: 'editNote', noteId: 'e', patch: { tick: 1950 } }); });
        hold(noteElement('e'), 3840 + 2000, 44, 44);
        const [last] = screen.getAllByRole('menu').slice(-1);
        expect(Number.parseFloat(noteElement('e').style.getPropertyValue('--would'))).toBeCloseTo(-30 * pxPerTick());
        fireEvent.mouseUp(last!, { button: 2, clientX: (3840 + 2000) * pxPerTick() + 44, clientY: 344 });
        expect(noteOf('e')!.tick).toBe(1920);
    });
});

describe('the menu key', () => {
    it('brings the ring to what is chosen, and the arrows and Enter use it', () => {
        act(() => useEditingContextStore.getState().setSelection('arrangement', { noteIds: ['c'] }));
        press('ContextMenu');
        fireEvent.keyDown(ring()!, { key: 'ArrowDown' });
        expect(document.activeElement).toBe(screen.getByRole('menuitem', { name: 'Remove' }));
        fireEvent.click(document.activeElement!);
        expect(notes().map((note) => note.id)).toEqual(['e', 'g']);
    });
});
