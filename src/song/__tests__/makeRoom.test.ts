/**
 * Room in a song and time taken out of it, by the keys: as long as what is
 * chosen, in the whole song, and the playhead stays in its place of the music.
 */

import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { setSongTransportDriver, useArrangementStore } from '../../store/arrangementStore';
import { useEditingContextStore } from '../../store/editingContextStore';
import { useHistoryStore } from '../../store/historyStore';
import { makeRoom, takeTimeOut } from '../editingActions';
import type { Arrangement } from '../types';

const BAR = 3840;
const SONG: Arrangement = {
    name: 'Song', tempoBpm: 120, ppq: 960, timeSignature: [4, 4], graph: { nodes: [], connections: [] },
    sources: { s: { id: 's', kind: 'midi', name: 's', lengthTick: BAR, notes: [] } },
    tracks: ['a', 'b'].map((id, t) => ({ id, ref: id, name: id, clips: [0, 1, 2, 3].map((bar) => ({ id: `${id}${bar}`, sourceId: 's', startTick: (bar + t) * BAR, lengthTick: BAR })) })),
    locations: [{ id: 'hit', name: 'Hit', kind: 'mark', startTick: 3 * BAR }],
};
const store = () => useArrangementStore.getState();
const starts = (track: number) => store().arrangement!.tracks[track]!.clips.map((clip) => clip.startTick / BAR);
const choose = (selection: Parameters<ReturnType<typeof useEditingContextStore.getState>['setSelection']>[1]) => useEditingContextStore.getState().setSelection('arrangement', selection);

beforeEach(() => {
    store().setArrangement(SONG);
    useHistoryStore.getState().clear();
    useArrangementStore.setState({ playheadTick: 0, isPlaying: false });
    useEditingContextStore.getState().clearSelection('arrangement');
});

describe('room', () => {
    it('is a bar where the playhead stands, and the playhead stands at its beginning', () => {
        useArrangementStore.setState({ playheadTick: 2 * BAR });
        expect(makeRoom()).toBe(true);
        expect(starts(0)).toEqual([0, 1, 3, 4]);
        expect(starts(1)).toEqual([1, 3, 4, 5]);
        expect(store().arrangement!.locations![0]!.startTick).toBe(4 * BAR);
        expect(store().playheadTick).toBe(2 * BAR);
    });

    it('is as long as what is chosen, in front of it and in every track', () => {
        choose({ clipIds: ['a1', 'a2'] });
        makeRoom();
        expect(starts(0)).toEqual([0, 3, 4, 5]);
        expect(starts(1)).toEqual([3, 4, 5, 6]);
    });
});

describe('time', () => {
    it('is taken out as far as it is chosen', () => {
        choose({ timeRange: { fromTick: BAR, toTick: 3 * BAR, trackIds: ['a'] } });
        expect(takeTimeOut()).toBe(true);
        expect(starts(0)).toEqual([0, 1]);
        expect(starts(1)).toEqual([1, 2]);
        expect(store().arrangement!.locations![0]!.startTick).toBe(BAR);
        expect(useEditingContextStore.getState().viewports.arrangement.selection.timeRange).toBeNull();
    });

    it('stays where nothing is chosen', () => {
        expect(takeTimeOut()).toBe(false);
        expect(useHistoryStore.getState().cursor).toBe(0);
    });
});

it('leaves a playhead that stands behind it in its place of the music, there and back', () => {
    useArrangementStore.setState({ playheadTick: 3.5 * BAR });
    choose({ clipIds: ['a1'] });
    const at = () => store().playheadTick / BAR;
    makeRoom();
    expect(at()).toBe(4.5);
    useHistoryStore.getState().undo();
    expect(at()).toBe(3.5);
    useHistoryStore.getState().redo();
    expect(at()).toBe(4.5);
    // What it stood on is gone: it stands where that was.
    choose({ timeRange: { fromTick: 4 * BAR, toTick: 6 * BAR, trackIds: ['a'] } });
    takeTimeOut();
    expect(at()).toBe(4);
    // An engine that has not answered yet is asked for the place it is on its way to.
    const seek = vi.fn();
    setSongTransportDriver({ play: vi.fn(), pause: vi.fn(), seek, loop: vi.fn(), lacks: () => '' });
    onTestFinished(() => setSongTransportDriver(null));
    choose({ clipIds: ['b0'] });
    makeRoom();
    makeRoom();
    expect(seek.mock.calls.map(([, tick]) => tick / BAR)).toEqual([5, 6]);
    setSongTransportDriver(null);
    store().seek(4 * BAR);
    // Any other edit leaves it alone.
    store().apply({ kind: 'setTempo', tempoBpm: 90 });
    expect(at()).toBe(4);
});
