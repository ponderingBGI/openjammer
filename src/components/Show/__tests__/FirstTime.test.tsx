/** The hand that comes by itself: for whom, when, and how often. */

import { act, cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useCoreKeys } from '../../../core/coreKeys';
import { useGraphStore } from '../../../store/graphStore';
import { useCanvasNavigationStore } from '../../../store/canvasNavigationStore';
import { useArrangementStore } from '../../../store/arrangementStore';
import { FirstTime } from '../FirstTime';
import { nextStep } from '../firstSteps';

const KEPT = 'openjammer:shown-once';
const kept = () => localStorage.getItem(KEPT);
const canvasOf = (...ids: string[]) => useGraphStore.setState({ nodes: new Map(ids.map((id) => [id, { id }])) as never });
const later = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));
const says = () => document.querySelector<HTMLElement>('.oj-shown__play')?.dataset.shown;

beforeEach(async () => {
    localStorage.clear();
    canvasOf('keys', 'synth', 'out');
    useCoreKeys.setState({ modes: new Map([['keys', 2]]) });
    document.body.innerHTML = '<div class="node-canvas"><div data-canvas-node-root="keys"><span data-core-key="60"></span></div></div>';
    document.elementFromPoint = () => document.querySelector('[data-core-key]');
    await import('../GhostHand');
    vi.useFakeTimers();
});
afterEach(() => {
    cleanup();
    vi.useRealTimers();
    localStorage.clear();
    document.body.innerHTML = '';
    canvasOf();
    useCoreKeys.setState({ modes: new Map() });
    useArrangementStore.setState({ isPlaying: false });
});

describe('somebody new', () => {
    it('is shown how the keys are switched on, twice, and not again', async () => {
        render(<FirstTime />);
        await later(4400);
        expect(says()).toBeUndefined();
        await later(200);
        expect(says()).toBe('shownSwitch');
        await later(4900);
        expect(says()).toBeUndefined();
        expect(kept()).toBe('play');
        act(() => { fireEvent.pointerMove(window); });
        await later(6000);
        // Nothing was heard yet, so nothing more comes.
        expect(says()).toBeUndefined();
    });

    it('is left alone the moment they do something, and shown it later when that came early', async () => {
        render(<FirstTime />);
        await later(4600);
        act(() => { fireEvent.pointerMove(window); });
        expect(says()).toBe('shownSwitch');
        act(() => { fireEvent.pointerDown(window); });
        expect(says()).toBeUndefined();
        expect(kept()).toBe('');
        await later(4600);
        expect(says()).toBe('shownSwitch');
    });

    it('needs no showing of what they did and left again before they rested', async () => {
        render(<FirstTime />);
        await later(4600);
        useCanvasNavigationStore.setState({ currentViewNodeId: 'synth' });
        act(() => { fireEvent.keyDown(window, { key: 'q' }); });
        useCanvasNavigationStore.setState({ currentViewNodeId: null });
        expect(kept()).toBe('inside');
    });

    it('is not disturbed while the song plays or something is open', async () => {
        render(<FirstTime />);
        useArrangementStore.setState({ isPlaying: true });
        await later(4600);
        expect(says()).toBeUndefined();
        useArrangementStore.setState({ isPlaying: false });
        document.body.insertAdjacentHTML('beforeend', '<div class="oj-beside"></div>');
        await later(4600);
        expect(says()).toBeUndefined();
        document.querySelector('.oj-beside')!.remove();
        await later(4600);
        expect(says()).toBe('shownSwitch');
    });
});

describe('what comes next', () => {
    it('is nothing, ever, for somebody with a project of their own', () => {
        canvasOf('keys', 'synth', 'out', 'reverb');
        expect(nextStep()).toBe(false);
        canvasOf('keys', 'synth', 'out');
        expect(nextStep()).toBe(false);
    });

    it('waits for the project', () => {
        canvasOf();
        expect(nextStep()).toBeNull();
        expect(kept()).toBeNull();
    });

    it('leaves out what was done already', () => {
        expect(nextStep()).toBe('play');
        canvasOf('keys', 'synth', 'out', 'reverb');
        localStorage.setItem(KEPT, 'play inside');
        expect(nextStep()).toBe(false);
        expect(kept()).toBe('play inside add');
    });
});
