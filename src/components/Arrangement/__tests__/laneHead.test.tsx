/** The head of a lane: pulled sideways it is the track's level, up or down its place, and the right button brings its tools. */

import { act, cleanup, fireEvent, screen } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Arrangement } from '../../../song/types';
import { useArrangementStore } from '../../../store/arrangementStore';
import { useEditingContextStore } from '../../../store/editingContextStore';
import { useHistoryStore } from '../../../store/historyStore';
import { useTrackLaneViewStore } from '../../../store/trackLaneViewStore';
import { by, chosen, click, drag, goInside, press, SONG, stubBrowser, undoSteps } from '../../PianoRoll/__tests__/inside';
import { placeOfDb, sayDb } from '../laneLevel';
import { setTimelineLevelSource } from '../timelineSignalLevels';

const WIDTH = 148;
const THREE: Arrangement = {
    ...SONG,
    graph: { nodes: ['bass', 'drums', 'pad'].map((ref) => ({ ref, type: 'instrument', data: { instrumentId: 'karplus-nylon' } })), connections: [] },
    tracks: [...SONG.tracks, { id: 'pad', ref: 'pad', name: 'Pad', clips: [], gainDb: -12 }],
};

beforeAll(() => {
    stubBrowser();
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
        const row = this.closest('.arrangement-track');
        const top = row?.parentElement ? [...row.parentElement.children].indexOf(row) * 72 : 0;
        return new DOMRect(0, top, WIDTH, 72);
    });
});
beforeEach(() => {
    vi.useFakeTimers({ toFake: ['requestAnimationFrame', 'cancelAnimationFrame', 'performance', 'setTimeout', 'clearTimeout'] });
    document.elementFromPoint = () => null;
    goInside('bass', 'line-1', THREE);
    act(() => useTrackLaneViewStore.setState(useTrackLaneViewStore.getInitialState(), true));
});
afterEach(() => { cleanup(); setTimelineLevelSource(null); vi.useRealTimers(); });

const track = (id: string) => useArrangementStore.getState().arrangement!.tracks.find((item) => item.id === id)!;
const order = () => useArrangementStore.getState().arrangement!.tracks.map((item) => item.id);
const level = (id: string) => track(id).gainDb ?? 0;
const row = (id: string) => document.querySelector<HTMLElement>(`.arrangement-track[data-track-id="${id}"]`)!;
const head = (id: string) => row(id).querySelector<HTMLElement>('.arrangement-track__header')!;
const choose = (...trackIds: string[]) => act(() => useEditingContextStore.getState().setSelection('arrangement', { trackIds }));
const undo = () => act(() => useHistoryStore.getState().undo());
const HAND = { clientX: 60, clientY: 40 };
const way = (from: number, to: number) => (placeOfDb(to) - placeOfDb(from)) * WIDTH;

describe('a pull sideways', () => {
    it('is the level, says it beside the name meanwhile, and is one step of undo', () => {
        const pull = [by(HAND, -5), by(HAND, -20), by(HAND, -5 + way(0, -12))];
        drag(head('bass'), HAND, pull, {}, 'held');
        expect(level('bass')).toBeCloseTo(-12, 0);
        expect(head('bass').querySelector('output')!.textContent).toBe(sayDb(level('bass')));
        expect(head('bass').className).toContain('is-turned');
        fireEvent(window, new PointerEvent('pointerup', { pointerId: 7 } as PointerEventInit));
        expect(head('bass').className).not.toContain('is-turned');
        expect([level('drums'), undoSteps()]).toEqual([0, 1]);
        undo();
        expect(level('bass')).toBe(0);
    });

    it('is taken back by Escape', () => {
        drag(head('bass'), HAND, [by(HAND, 5), by(HAND, 30)], {}, 'Escape');
        expect([level('bass'), undoSteps()]).toEqual([0, 0]);
    });

    it('ends at silence on the left and at the most there is on the right, and comes back from there with the hand', () => {
        drag(head('bass'), HAND, [by(HAND, -5), by(HAND, -500)]);
        expect(level('bass')).toBe(-60);
        drag(head('bass'), HAND, [by(HAND, 5), by(HAND, 500)]);
        expect(level('bass')).toBe(12);
        drag(head('bass'), HAND, [by(HAND, 5), by(HAND, 200), by(HAND, 5)]);
        expect(level('bass')).toBe(12);
    });

    it('holds at 0 dB, and Shift goes past it in fine steps', () => {
        drag(head('pad'), HAND, [by(HAND, 5), by(HAND, 7 + way(-12, 0))]);
        expect(level('pad')).toBe(0);
        drag(head('bass'), HAND, [by(HAND, 5), by(HAND, 15)], { shiftKey: true });
        expect(level('bass')).toBeGreaterThan(0);
        expect(level('bass')).toBeLessThan(0.5);
    });

    it('takes along all that are chosen, each as far from the other as it was', () => {
        choose('bass', 'pad');
        drag(head('bass'), HAND, [by(HAND, -5), by(HAND, -5 + way(0, -6))]);
        expect(level('pad') - level('bass')).toBeCloseTo(-12);
        expect([level('drums'), undoSteps()]).toEqual([0, 1]);
        expect(chosen().trackIds).toEqual(['bass', 'pad']);
        drag(head('bass'), HAND, [by(HAND, -5), by(HAND, -500)]);
        expect([level('bass'), level('pad')]).toEqual([-60, -60]);
        // One that is not among them goes alone.
        drag(head('drums'), HAND, [by(HAND, -5), by(HAND, -40)]);
        expect([level('bass'), chosen().trackIds]).toEqual([-60, ['drums']]);
    });
});

describe('a level the song moves', () => {
    const LINED: Arrangement = {
        ...THREE,
        tracks: THREE.tracks.map((item) => (item.id === 'pad' ? { ...item, automation: [{ id: 'loud', ref: 'pad:output:gain', param: 0, interp: 'Linear' as const, points: [{ tick: 0, value: -20 }, { tick: 9600, value: 0 }] }] } : item)),
    };
    const line = () => track('pad').automation![0]!.points.map(({ value }) => value);
    const slider = () => screen.getByRole('slider', { name: 'Pad level' }) as HTMLInputElement;
    beforeEach(() => { cleanup(); goInside('bass', 'line-1', LINED); act(() => useArrangementStore.getState().seek(0)); });

    it('is where its line has it, and not where the track was left', () => {
        expect(slider().getAttribute('aria-valuetext')).toBe('−20.0 dB');
        act(() => useArrangementStore.getState().seek(4800));
        expect(slider().getAttribute('aria-valuetext')).toBe('−10.0 dB');
    });

    it('is pulled along with the whole line while the song stands still, in one step', () => {
        drag(head('pad'), HAND, [by(HAND, 5), by(HAND, 5 + way(-20, -10))]);
        act(() => { vi.advanceTimersByTime(1000); });
        const [first, last] = line();
        expect(first).toBeCloseTo(-10, 0);
        expect(last! - first!).toBeGreaterThan(15);
        // The track's own level is not touched: the line has it.
        expect([level('pad'), undoSteps()]).toEqual([-12, 1]);
        undo();
        expect(line()).toEqual([-20, 0]);
    });

    it('is taken back by Escape', () => {
        drag(head('pad'), HAND, [by(HAND, 5), by(HAND, 40)], {}, 'Escape');
        act(() => { vi.advanceTimersByTime(1000); });
        expect([line(), undoSteps()]).toEqual([[-20, 0], 0]);
    });
});

describe('the other ways to the level', () => {
    it('a double click on its handle is 0 dB', () => {
        fireEvent.doubleClick(head('pad').querySelector('.arrangement-track__lid')!);
        expect(level('pad')).toBe(0);
    });

    it('the arrows turn it by half a dB, with Shift by three', () => {
        const slider = screen.getByRole('slider', { name: 'Pad level' });
        fireEvent.keyDown(slider, { key: 'ArrowUp' });
        expect(level('pad')).toBe(-11.5);
        fireEvent.keyDown(slider, { key: 'ArrowLeft', shiftKey: true });
        expect(level('pad')).toBe(-14.5);
        expect(slider.getAttribute('aria-valuetext')).toBe('−14.5 dB');
    });

    it('what plays reaches the edge when it is as loud as the level lets it, and is red above full scale', () => {
        let deliver: (levels: ReadonlyMap<string, number>) => void = () => {};
        setTimelineLevelSource((to) => { deliver = to; return () => {}; });
        const heard = () => Number(/scaleX\((.*)\)/.exec(head('pad').querySelector<HTMLElement>('.arrangement-track__sound')!.style.transform)![1]);
        const play = (peak: number) => act(() => { deliver(new Map([['pad', peak]])); vi.advanceTimersByTime(40); });
        play(10 ** (-12 / 20));
        expect(heard()).toBeCloseTo(placeOfDb(-12));
        expect(head('pad').querySelector('.is-clipping')).toBeNull();
        play(1.2);
        expect(head('pad').querySelector('.is-clipping')).not.toBeNull();
    });
});

describe('a pull up or down', () => {
    it('is its place among the others, and leaves the level alone', () => {
        drag(head('bass'), HAND, [by(HAND, 1, 6), by(HAND, 30, 100)]);
        expect(order()).toEqual(['drums', 'bass', 'pad']);
        expect([level('bass'), undoSteps()]).toEqual([0, 1]);
    });
});

describe('a press', () => {
    it('chooses the track, also one of several, and Ctrl adds to them', () => {
        click(head('bass'), HAND);
        expect(chosen().trackIds).toEqual(['bass']);
        click(head('pad'), HAND, { ctrlKey: true });
        expect(chosen().trackIds).toEqual(['bass', 'pad']);
        click(head('bass'), HAND);
        expect(chosen().trackIds).toEqual(['bass']);
        click(head('pad'), HAND, { shiftKey: true });
        expect(chosen().trackIds).toEqual(['bass', 'drums', 'pad']);
        expect(undoSteps()).toBe(0);
    });
});

describe('the ring on a head', () => {
    function flick(id: string, dx: number, dy: number) {
        fireEvent.mouseDown(head(id), { button: 2, clientX: 60, clientY: 300 });
        const ring = screen.getByRole('menu');
        fireEvent.mouseMove(ring, { clientX: 60 + dx, clientY: 300 + dy });
        const would = row(id).dataset.wouldBe;
        fireEvent.mouseUp(ring, { button: 2, clientX: 60 + dx, clientY: 300 + dy });
        return would;
    }

    it('to the left mutes it, down removes it with what is in it', () => {
        expect(flick('drums', -60, 0)).toBe('mute');
        expect(track('drums').mute).toBe(true);
        expect(flick('drums', 0, 60)).toBe('remove');
        expect(order()).toEqual(['bass', 'pad']);
        undo();
        expect(track('drums').clips).toHaveLength(1);
    });

    it('up and to the left shows the line its level follows, and its cross puts it away', () => {
        flick('bass', -44, -44);
        expect(track('bass').automation).toHaveLength(1);
        fireEvent.click(screen.getByRole('button', { name: 'Hide automation for Bass' }));
        expect(screen.queryByRole('button', { name: 'Hide automation for Bass' })).toBeNull();
        expect(track('bass').automation).toHaveLength(1);
    });

    it('is about all that are chosen', () => {
        choose('bass', 'drums');
        flick('drums', 0, 60);
        expect(order()).toEqual(['pad']);
    });
});

describe('Delete', () => {
    it('takes the chosen track, and never when something else is in the hand', () => {
        choose('drums');
        press('Delete');
        expect(order()).toEqual(['bass', 'pad']);
        act(() => useEditingContextStore.getState().setSelection('arrangement', { clipIds: ['line-2'], trackIds: ['bass'] }));
        press('Delete');
        expect(order()).toEqual(['bass', 'pad']);
        expect(track('bass').clips.map((clip) => clip.id)).toEqual(['line-1']);
        press('Delete');
        expect(order()).toEqual(['bass', 'pad']);
    });
});

describe('where it stands', () => {
    it('is a knob: one step of undo, and it holds in the middle', () => {
        const knob = screen.getByRole('slider', { name: 'Bass pan' });
        drag(knob, HAND, [by(HAND, 0, -20), by(HAND, 0, -40)]);
        expect(track('bass').pan).toBeGreaterThan(0.3);
        expect([level('bass'), undoSteps()]).toEqual([0, 1]);
        undo();
        drag(knob, HAND, [by(HAND, 0, -2)]);
        expect(track('bass').pan ?? 0).toBe(0);
    });
});
