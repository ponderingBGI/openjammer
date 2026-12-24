/** The place under the last lane: a track is asked for there. */

import { act, cleanup, fireEvent, screen } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { useTrackLaneViewStore } from '../../../store/trackLaneViewStore';
import { useArrangementStore } from '../../../store/arrangementStore';
import { goInside, stubBrowser } from '../../PianoRoll/__tests__/inside';

const asked = vi.fn();
const heard = (event: Event) => asked((event as CustomEvent).detail);
const content = () => document.querySelector<HTMLElement>('.arrangement-timeline-content')!;
/** jsdom lays nothing out: what lies under the hand is said here. */
const under = (element: Element) => { document.elementFromPoint = () => element; };
const clips = () => useArrangementStore.getState().arrangement!.tracks.flatMap((track) => track.clips).length;
const AT = { clientX: 700, clientY: 400 };

beforeAll(stubBrowser);
beforeEach(() => {
    asked.mockClear();
    window.addEventListener('openjammer:ask', heard);
    goInside();
});
afterEach(() => {
    window.removeEventListener('openjammer:ask', heard);
    cleanup();
});
const outside = () => act(() => { useTrackLaneViewStore.setState(useTrackLaneViewStore.getInitialState(), true); });

describe('the place under the last lane', () => {
    it('asks for a track at its plus, over it', () => {
        outside();
        fireEvent.click(screen.getByRole('button', { name: 'Add a track' }), { ...AT, detail: 1 });
        expect(asked).toHaveBeenCalledExactlyOnceWith({ over: { x: 700, y: 400 }, track: true });
    });

    it('asks for one on a double click, and makes no clip', () => {
        outside();
        const before = clips();
        under(content());
        fireEvent.doubleClick(content(), AT);
        expect(asked).toHaveBeenCalledExactlyOnceWith({ over: { x: 700, y: 400 }, track: true });
        expect(clips()).toBe(before);
    });

    it('asks for one with the right button, unless that pulls the view', () => {
        outside();
        under(content());
        fireEvent.mouseDown(content(), { button: 2, ...AT });
        fireEvent.mouseMove(window, { clientX: 640, clientY: 400 });
        fireEvent.mouseUp(window, { button: 2, clientX: 640, clientY: 400 });
        expect(asked).not.toHaveBeenCalled();
        fireEvent.mouseDown(content(), { button: 2, ...AT });
        fireEvent.mouseUp(window, { button: 2, ...AT });
        expect(asked).toHaveBeenCalledOnce();
    });

    it('is not there inside a clip, and a lane and the ruler keep their own', () => {
        expect(screen.queryByRole('button', { name: 'Add a track' })).toBeNull();
        outside();
        for (const other of ['.arrangement-track', '.arrangement-ruler-shell']) {
            const there = document.querySelector(other)!;
            expect(there).not.toBeNull();
            under(there);
            fireEvent.doubleClick(content(), AT);
        }
        expect(asked).not.toHaveBeenCalled();
    });
});
