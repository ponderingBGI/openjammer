/**
 * The roll at the end of a loop that was played like a show: it is there once
 * there is something to pull out, says how much, and a press of a hand or a
 * key lets all of it off in one step of undo.
 */

import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { followShow } from '../../../song/show';
import { buildTempoMap, tickToSample } from '../../../song/tempoMap';
import type { Arrangement, Location } from '../../../song/types';
import { setSongTransportDriver, useArrangementStore } from '../../../store/arrangementStore';
import { useHistoryStore } from '../../../store/historyStore';
import { LoopRoll } from '../LoopRoll';

const BAR = 3840;
const LOOP: Location & { endTick: number } = { id: 'loop', name: 'Loop', kind: 'loop', startTick: 0, endTick: BAR };
const SONG: Arrangement = {
    name: 'Song', tempoBpm: 120, ppq: 960, timeSignature: [4, 4], graph: { nodes: [], connections: [] },
    sources: { s: { id: 's', kind: 'midi', name: 's', lengthTick: BAR, notes: [{ id: 'n', tick: 0, durTick: 240, pitch: 40, vel: 90 }] } },
    tracks: [{ id: 'bass', ref: 'bass', name: 'Bass', clips: [{ id: 'c', sourceId: 's', startTick: 0, lengthTick: BAR }] }],
    locations: [LOOP],
};
const store = () => useArrangementStore.getState();
const round = () => {
    if (!store().isPlaying) store().play(0);
    for (let tick = 0; tick < BAR; tick += 120) store().receiveTransportFrame({ tick, sample: tickToSample(buildTempoMap(SONG), tick), bar: 1, beat: 1, phase: 0, motion: 1, rec: false, loop_on: true });
};
const mute = (on: boolean) => store().apply({ kind: 'setTrackMute', trackId: 'bass', mute: on });
const clips = () => store().arrangement!.tracks[0]!.clips.map(({ startTick, lengthTick }) => [startTick / BAR, lengthTick / BAR]).sort((a, b) => a[0]! - b[0]!);
const onOut = vi.fn();
const roll = () => screen.queryByRole('button', { name: /^Unroll/ });

let unfollow = () => {};
beforeEach(() => {
    setSongTransportDriver({ play: vi.fn(), pause: vi.fn(), seek: vi.fn(), loop: vi.fn(), lacks: () => '' });
    store().setArrangement(SONG);
    useArrangementStore.setState({ playheadTick: 0, playOriginTick: 0, transportPending: null, pendingSeekSample: null, isPlaying: false, isRecording: false, transportMotion: 0, loopEnabled: true, loopOn: true });
    useHistoryStore.getState().clear();
    unfollow = followShow();
    onOut.mockReset();
    render(<LoopRoll loop={LOOP} pxPerTick={0.1} onOut={onOut} />);
});
afterEach(() => {
    cleanup();
    unfollow();
    store().setArrangement(null);
    setSongTransportDriver(null);
});

it('hangs at the loop only once something was done in it, and says how many rounds it holds', () => {
    act(() => { round(); round(); });
    expect(roll()).toBeNull();
    act(() => { mute(true); round(); });
    expect(roll()!.getAttribute('aria-label')).toBe('Unroll 3 rounds into the song');
    expect(roll()!.style.left).toBe(`${BAR * 0.1}px`);
    act(() => { round(); });
    expect(roll()!.getAttribute('aria-label')).toBe('Unroll 4 rounds into the song');
});

for (const [what, press] of [
    ['Enter', () => { fireEvent.keyDown(roll()!, { key: 'Enter' }); }],
    ['a press', () => {
        fireEvent.pointerDown(roll()!, { button: 0, pointerId: 1, clientX: BAR * 0.1 });
        fireEvent.pointerUp(window, { button: 0, pointerId: 1, clientX: BAR * 0.1 });
    }],
    ['a pull as far as it goes', () => {
        fireEvent.pointerDown(roll()!, { button: 0, pointerId: 1, clientX: BAR * 0.1 });
        for (const bars of [2, 3, 5]) fireEvent.pointerMove(window, { pointerId: 1, buttons: 1, clientX: BAR * 0.1 * bars });
        fireEvent.pointerUp(window, { button: 0, pointerId: 1, clientX: BAR * 0.1 * 5 });
    }],
] as const) it(`lets all of it off with ${what}, in one step of undo`, () => {
    const field = document.createElement('div');
    field.className = 'arrangement-ruler-content';
    act(() => { round(); mute(true); round(); mute(false); round(); });
    field.append(roll()!.parentElement!);
    document.body.append(field);
    const { cursor } = useHistoryStore.getState();
    act(press);
    expect(useHistoryStore.getState().cursor).toBe(cursor + 1);
    // Silent for one round, from the end of the first on.
    expect(clips()).toEqual([[0, 1], [2, 1]]);
    expect(onOut).toHaveBeenCalledWith(0, 3 * BAR);
    act(() => { useHistoryStore.getState().undo(); });
    expect(clips()).toEqual([[0, 1]]);
    field.remove();
});

it('comes out as it was when the hand took it, however often the loop goes round under the hand', () => {
    const field = document.createElement('div');
    field.className = 'arrangement-ruler-content';
    act(() => { mute(true); round(); mute(false); round(); });
    field.append(roll()!.parentElement!);
    document.body.append(field);
    act(() => {
        fireEvent.pointerDown(roll()!, { button: 0, pointerId: 1, clientX: BAR * 0.1 });
        fireEvent.pointerMove(window, { pointerId: 1, buttons: 1, clientX: BAR * 0.15 });
    });
    act(() => { round(); round(); });
    act(() => {
        fireEvent.pointerMove(window, { pointerId: 1, buttons: 1, clientX: BAR * 0.5 });
        fireEvent.pointerUp(window, { button: 0, pointerId: 1, clientX: BAR * 0.5 });
    });
    expect(clips()).toEqual([[1, 1]]);
    expect(onOut).toHaveBeenCalledWith(0, 2 * BAR);
    field.remove();
});
