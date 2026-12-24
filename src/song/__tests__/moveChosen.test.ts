/** The arrows: a marked part and chosen clips on their way through the song. */

import { beforeEach, describe, expect, it } from 'vitest';
import { useArrangementStore } from '../../store/arrangementStore';
import { useEditingContextStore } from '../../store/editingContextStore';
import { useHistoryStore } from '../../store/historyStore';
import { moveChosenDown, nudgeChosen } from '../editingActions';
import type { Arrangement } from '../types';

const BAR = 3840;
const SONG: Arrangement = {
    name: 'Song', tempoBpm: 120, ppq: 960, timeSignature: [4, 4], graph: { nodes: [], connections: [] },
    sources: { s: { id: 's', kind: 'midi', name: 's', lengthTick: 8 * BAR, notes: [] } },
    tracks: ['a', 'b', 'c'].map((id) => ({ id, ref: id, name: id, clips: id === 'c' ? [] : [{ id: `${id}1`, sourceId: 's', startTick: 0, lengthTick: 8 * BAR }] })),
};
const store = () => useArrangementStore.getState();
const lies = (track: number) => store().arrangement!.tracks[track]!.clips.map((clip) => [clip.startTick / BAR, clip.lengthTick / BAR]).sort((one, other) => one[0]! - other[0]!);
const chosen = () => useEditingContextStore.getState().viewports.arrangement.selection;
const choose = (selection: Parameters<ReturnType<typeof useEditingContextStore.getState>['setSelection']>[1]) => useEditingContextStore.getState().setSelection('arrangement', selection);
const part = (from: number, to: number, ...trackIds: string[]) => ({ timeRange: { fromTick: from * BAR, toTick: to * BAR, trackIds } });

beforeEach(() => {
    store().setArrangement(SONG);
    useHistoryStore.getState().clear();
    useArrangementStore.setState({ playheadTick: 0, isPlaying: false });
    useEditingContextStore.getState().clearSelection('arrangement');
});

describe('a marked part under the arrows', () => {
    it('goes along, and what it passed is there again', () => {
        choose(part(2, 4, 'a'));
        nudgeChosen(1, 'bar');
        expect(lies(0)).toEqual([[0, 2], [3, 2], [5, 3]]);
        nudgeChosen(1, 'bar');
        nudgeChosen(1, 'bar');
        expect(lies(0)).toEqual([[0, 2], [4, 1], [5, 2], [7, 1]]);
        expect(chosen().timeRange).toMatchObject({ fromTick: 5 * BAR, toTick: 7 * BAR });
        for (let back = 0; back < 3; back++) nudgeChosen(-1, 'bar');
        expect(lies(0)).toEqual([[0, 8]]);
    });

    it('goes to other tracks, and not past the last', () => {
        choose(part(2, 4, 'a', 'b'));
        moveChosenDown(1);
        expect(chosen().timeRange?.trackIds).toEqual(['b', 'c']);
        expect([lies(0), lies(1), lies(2)]).toEqual([[[0, 2], [4, 4]], [[0, 2], [2, 2], [4, 4]], [[2, 2]]]);
        moveChosenDown(1);
        expect(chosen().timeRange?.trackIds).toEqual(['b', 'c']);
        moveChosenDown(-1);
        expect([lies(0), lies(1), lies(2)]).toEqual([[[0, 8]], [[0, 8]], []]);
    });

    it('is one step to take back each time, and stays where the song begins', () => {
        choose(part(1, 2, 'a'));
        nudgeChosen(-1, 'bar');
        nudgeChosen(-1, 'bar');
        expect(chosen().timeRange).toMatchObject({ fromTick: 0, toTick: BAR });
        expect(useHistoryStore.getState().entries).toHaveLength(1);
        useHistoryStore.getState().undo();
        expect(lies(0)).toEqual([[0, 8]]);
        expect(chosen().timeRange).toMatchObject({ fromTick: BAR, toTick: 2 * BAR });
    });

    it('begins anew after something else was done', () => {
        choose(part(2, 4, 'a'));
        nudgeChosen(1, 'bar');
        store().apply({ kind: 'setClipMute', clipId: 'b1', mute: true });
        nudgeChosen(-1, 'bar');
        expect(lies(0)).toEqual([[0, 2], [2, 2], [5, 3]]);
    });
});

describe('chosen clips under the arrows', () => {
    it('go to other tracks together, or not at all', () => {
        choose({ clipIds: ['a1', 'b1'] });
        moveChosenDown(1);
        expect([lies(0), lies(1), lies(2)]).toEqual([[], [[0, 8]], [[0, 8]]]);
        moveChosenDown(1);
        expect([lies(0), lies(1), lies(2)]).toEqual([[], [[0, 8]], [[0, 8]]]);
    });

    it('go along by the bar', () => {
        choose({ clipIds: ['a1'] });
        nudgeChosen(1, 'bar');
        expect([lies(0), lies(1)]).toEqual([[[1, 8]], [[0, 8]]]);
    });
});
