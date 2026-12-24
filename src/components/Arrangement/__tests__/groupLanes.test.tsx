/** Tracks put together on the timeline: by a hand that holds one on another, by the keys, and folded into one lane. */

import { act, cleanup, fireEvent } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Arrangement } from '../../../song/types';
import { useArrangementStore } from '../../../store/arrangementStore';
import { useEditingContextStore } from '../../../store/editingContextStore';
import { useHistoryStore } from '../../../store/historyStore';
import { useTrackLaneViewStore } from '../../../store/trackLaneViewStore';
import { drag, goInside, press, SONG, stubBrowser, undoSteps } from '../../PianoRoll/__tests__/inside';

const LANE = 72;
const track = (id: string, into?: string) => ({ ...SONG.tracks[0]!, id, ref: id, name: id, clips: SONG.tracks[0]!.clips.map((clip) => ({ ...clip, id: `${clip.id}-${id}` })), ...(into ? { into } : {}) });
const song = (...tracks: Arrangement['tracks']): Arrangement => ({ ...SONG, tracks });
const FLAT = song(track('tom'), track('hat'), track('bass'), track('keys'));
const DRUMS = song({ id: 'drums', ref: 'drums', name: 'Drums', clips: [] }, track('tom', 'drums'), track('hat', 'drums'), track('bass'));

beforeAll(() => {
    stubBrowser();
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
        const row = this.closest('.arrangement-track');
        const top = row?.parentElement ? [...row.parentElement.children].indexOf(row) * LANE : 0;
        return new DOMRect(0, top, 148, LANE);
    });
});
beforeEach(() => {
    vi.useFakeTimers({ toFake: ['requestAnimationFrame', 'cancelAnimationFrame', 'performance', 'setTimeout', 'clearTimeout'] });
    document.elementFromPoint = () => null;
});
afterEach(() => { cleanup(); vi.useRealTimers(); });

function open(arrangement: Arrangement) {
    goInside(arrangement.tracks.at(-1)!.id!, arrangement.tracks.at(-1)!.clips[0]!.id!, arrangement);
    act(() => useTrackLaneViewStore.setState(useTrackLaneViewStore.getInitialState(), true));
}
const lanes = () => useArrangementStore.getState().arrangement!.tracks.map(({ id, into, name }) => { const it = id!.startsWith('track') ? `[${name}]` : id!; return into ? `${it}<${into.startsWith('track') ? 'new' : into}` : it; }).join(' ');
const row = (id: string) => document.querySelector<HTMLElement>(`.arrangement-track[data-track-id="${id}"]`);
const head = (id: string) => row(id)!.querySelector<HTMLElement>('.arrangement-track__header')!;
/** Where a hand is on the lane `index`, `part` of its height down. */
const on = (index: number, part: number) => ({ clientX: 60, clientY: (index + part) * LANE });
const letGo = () => fireEvent(window, new PointerEvent('pointerup', { pointerId: 7 } as PointerEventInit));
const wait = (ms: number) => act(() => { vi.advanceTimersByTime(ms); });
const choose = (...trackIds: string[]) => act(() => useEditingContextStore.getState().setSelection('arrangement', { trackIds }));
const chosen = () => useEditingContextStore.getState().viewports.arrangement.selection.trackIds;
const undo = () => act(() => useHistoryStore.getState().undo());

describe('a track held on another', () => {
    it('goes together with it once the hand stands there, one step of undo', () => {
        open(FLAT);
        drag(head('bass'), on(2, 0.5), [on(1, 0.9), on(0, 0.5)], {}, 'held');
        expect(row('tom')!.className).not.toContain('is-taking');
        wait(400);
        expect(row('tom')!.className).toContain('is-taking');
        letGo();
        expect(lanes()).toBe('[tom + bass] tom<new bass<new hat keys');
        expect(undoSteps()).toBe(1);
        undo();
        expect(lanes()).toBe('tom hat bass keys');
    });

    it('only passes it by when it does not stand still: it is put above or below', () => {
        open(FLAT);
        drag(head('keys'), on(3, 0.5), [on(1, 0.4)], {}, 'held');
        wait(100);
        letGo();
        expect(lanes()).toBe('tom keys hat bass');
    });

    it('goes into a group it stands on, or is let go among its lanes, and out again below them', () => {
        open(DRUMS);
        drag(head('bass'), on(3, 0.5), [on(0, 0.5)], {}, 'held');
        wait(400);
        letGo();
        expect(lanes()).toBe('drums tom<drums hat<drums bass<drums');
        undo();
        drag(head('bass'), on(3, 0.5), [on(1, 0.8)]);
        expect(lanes()).toBe('drums tom<drums bass<drums hat<drums');
        undo();
        drag(head('tom'), on(1, 0.5), [on(3, 0.9)]);
        expect(lanes()).toBe('drums hat<drums bass tom');
        undo();
        // Escape leaves it as it was.
        drag(head('tom'), on(1, 0.5), [on(3, 0.9)], {}, 'Escape');
        expect(lanes()).toBe('drums tom<drums hat<drums bass');
    });

    it('takes a whole group along, and never puts it into itself', () => {
        open(DRUMS);
        drag(head('drums'), on(0, 0.5), [on(3, 0.8)], {}, 'held');
        expect(row('hat')!.style.transform).toBe(row('drums')!.style.transform);
        expect(row('bass')!.style.transform).toBe(`translateY(${-3 * LANE}px)`);
        letGo();
        expect(lanes()).toBe('bass drums tom<drums hat<drums');
        undo();
        drag(head('drums'), on(0, 0.5), [on(1, 0.5)], {}, 'held');
        wait(400);
        letGo();
        expect(lanes()).toBe('drums tom<drums hat<drums bass');
    });
});

describe('with the keys', () => {
    it('Ctrl+G puts what is chosen together, Ctrl+Shift+G takes it apart', () => {
        open(FLAT);
        choose('hat', 'keys', 'bass');
        press('g', { ctrlKey: true });
        expect(lanes()).toBe('tom [hat +2] hat<new bass<new keys<new');
        expect(chosen()).toHaveLength(1);
        press('g', { ctrlKey: true, shiftKey: true });
        expect(lanes()).toBe('tom hat bass keys');
        expect(chosen()).toEqual(['hat', 'bass', 'keys']);
        choose('tom');
        press('g', { ctrlKey: true });
        expect([lanes(), undoSteps()]).toEqual(['tom hat bass keys', 2]);
    });

    it('Delete takes a group away with all in it', () => {
        open(DRUMS);
        choose('drums');
        press('Delete');
        expect(lanes()).toBe('bass');
        undo();
        expect(lanes()).toBe('drums tom<drums hat<drums bass');
    });

    it('E folds the chosen group into one lane, and opens it again', () => {
        vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
        open(DRUMS);
        choose('drums');
        press('e');
        wait(60);
        const part = useTrackLaneViewStore.getState().folds.drums!;
        expect(part).toBeGreaterThan(0);
        expect(part).toBeLessThan(1);
        expect(parseFloat(row('tom')!.style.height)).toBeCloseTo(LANE * (1 - part), 1);
        wait(1500);
        expect([row('tom'), row('hat')]).toEqual([null, null]);
        // Two clips of each of its two tracks.
        expect(row('drums')!.querySelectorAll('.arrangement-group > span')).toHaveLength(4);
        press('e');
        wait(1500);
        expect(row('tom')!.style.height).toBe(`${LANE}px`);
        expect(undoSteps()).toBe(0);
    });
});

describe('what is in a group', () => {
    it('is silent with it, and heard when it is soloed', () => {
        open(DRUMS);
        act(() => { useArrangementStore.getState().apply({ kind: 'setTrackMute', trackId: 'drums', mute: true }); });
        expect(['drums', 'tom', 'bass'].map((id) => head(id).className.includes('is-silent'))).toEqual([true, true, false]);
        act(() => { useArrangementStore.getState().apply({ kind: 'setTrackSolo', trackId: 'tom', solo: true }); });
        expect(['drums', 'tom', 'hat', 'bass'].map((id) => row(id)!.className.includes('is-dimmed'))).toEqual([false, false, true, true]);
        act(() => { useArrangementStore.getState().apply([{ kind: 'setTrackSolo', trackId: 'tom', solo: false }, { kind: 'setTrackSolo', trackId: 'drums', solo: true }]); });
        expect(['drums', 'tom', 'hat', 'bass'].map((id) => row(id)!.className.includes('is-dimmed'))).toEqual([false, false, false, true]);
    });
});
