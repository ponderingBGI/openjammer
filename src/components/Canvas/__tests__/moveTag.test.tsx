/** What a dial did while the song played hangs on its card, and a dial the song moves is drawn where the song has it. */

import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setTrackParamSource, type AddressableParam } from '../../../song/automation';
import { normalizeArrangement } from '../../../song/normalize';
import { dialTurned, dropMove, followHands, useMove } from '../../../song/turns';
import type { AutomationLane } from '../../../song/types';
import { useArrangementStore } from '../../../store/arrangementStore';
import { useHistoryStore } from '../../../store/historyStore';
import { useTrackLaneViewStore } from '../../../store/trackLaneViewStore';
import { useUiViewStore } from '../../../store/uiViewStore';
import { useSongValue } from '../../Nodes/useSongValue';
import { MoveTag } from '../MoveTag';

const Q: AddressableParam = { ref: 'f.q', id: 0, name: 'q', min: 0, max: 1, default: 0, label: { group: 'Filter', name: 'q' } };
let tick = 0;
let unfollow = () => {};
const lanes = () => useArrangementStore.getState().arrangement!.tracks[0]!.automation ?? [];

function song(automation: AutomationLane[] = []): void {
    act(() => {
        useArrangementStore.getState().setArrangement(normalizeArrangement({
            name: 'Turns', tempoBpm: 125, ppq: 960, timeSignature: [4, 4], graph: { nodes: [], connections: [] },
            tracks: [{ id: 'lead', name: 'Lead', ref: 'lead', clips: [], automation }],
        }));
        useArrangementStore.setState({ isPlaying: true, currentTick: () => tick });
    });
    useHistoryStore.getState().clear();
}
/** A hand turns the dial from 0 to `to` in half a second of the song. */
function turn(to: number): void {
    act(() => {
        window.dispatchEvent(new Event('pointerdown'));
        for (let i = 1; i <= 20; i++) {
            tick += 50;
            vi.advanceTimersByTime(25);
            dialTurned('f', { q: (to * i) / 20 }, { q: (to * (i - 1)) / 20 });
        }
    });
    act(() => {
        window.dispatchEvent(new Event('pointerup'));
        vi.advanceTimersByTime(200);
    });
}

beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'performance', 'requestAnimationFrame', 'cancelAnimationFrame'] });
    setTrackParamSource(() => [Q]);
    tick = 1000;
    song();
    useUiViewStore.setState({ dockOpen: true, surface: 'arrangement' });
    unfollow = followHands();
});
afterEach(() => {
    unfollow();
    act(dropMove);
    cleanup();
    setTrackParamSource(null);
    useArrangementStore.setState({ isPlaying: false });
    vi.useRealTimers();
});

describe('the movement of a dial', () => {
    const cards = () => render(<><div data-canvas-node-root="f"><div className="oj-node" data-testid="card" /></div><MoveTag /></>);
    const tag = () => screen.queryByRole('button', { name: 'Put this movement in the song' });

    it('hangs on its card as a curve, and a press puts it in the song in one step', () => {
        cards();
        turn(0.8);
        expect(screen.getByTestId('card').contains(tag())).toBe(true);
        expect(tag()!.querySelectorAll('path')).toHaveLength(1);
        expect(lanes()).toHaveLength(0);
        fireEvent.click(tag()!);
        const [line] = lanes();
        expect([line!.ref, line!.interp]).toEqual(['f.q', 'Linear']);
        expect(line!.points.at(-1)!.value).toBeCloseTo(0.8);
        expect(useHistoryStore.getState().cursor).toBe(1);
        // The line is there to see, and the tag is gone once it has been seen going.
        expect(useTrackLaneViewStore.getState().automationLaneByTrack.lead).toBe(line!.id);
        act(() => { vi.advanceTimersByTime(300); });
        expect(tag()).toBeNull();
    });

    it('goes away by itself when nobody wants it, but not under the hand', () => {
        cards();
        turn(0.8);
        fireEvent.pointerEnter(tag()!.closest('.move-tag')!);
        act(() => { vi.advanceTimersByTime(20_000); });
        expect(tag()).not.toBeNull();
        fireEvent.pointerLeave(tag()!.closest('.move-tag')!);
        act(() => { vi.advanceTimersByTime(20_000); });
        expect(useMove.getState().move).toBeNull();
        act(() => { vi.advanceTimersByTime(300); });
        expect(tag()).toBeNull();
        expect(lanes()).toHaveLength(0);
    });
});

describe('a dial the song moves', () => {
    it('is drawn where the line is, and is its own again when the line is taken away', () => {
        const Dial = () => <output>{String(useSongValue('f.q'))}</output>;
        const shown = () => screen.getByRole('status').textContent;
        render(<Dial />);
        expect(shown()).toBe('undefined');
        tick = 500;
        song([{ id: 'l', ref: 'f.q', param: 0, interp: 'Linear', points: [{ tick: 0, value: 0 }, { tick: 1000, value: 1 }] }]);
        expect(shown()).toBe('0.5');
        song();
        expect(shown()).toBe('undefined');
    });
});
