/** A song begins with what the empty timeline showed: no lane goes away or moves when the first thing is kept. */

import { act } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { closePatch, showPatch } from '../../core/__tests__/corePatch';
import { useArrangementStore } from '../../store/arrangementStore';
import { useHistoryStore } from '../../store/historyStore';
import { useEditingContextStore } from '../../store/editingContextStore';
import { useUiViewStore } from '../../store/uiViewStore';
import { addTrack, instrumentPlayed, laneOf, laneTrack } from '../beginSong';
import { trackIsBound } from '../trackBinding';

const tracks = () => useArrangementStore.getState().arrangement!.tracks;
/** Keep something in the lane of what was played. */
function keep(player: string) {
    const { mintId, apply } = useArrangementStore.getState();
    const { trackId, verbs } = laneTrack(laneOf(instrumentPlayed(player)), mintId);
    if (verbs.length) apply(verbs);
    return trackId;
}

beforeEach(() => act(() => {
    useArrangementStore.setState({ arrangement: null });
    showPatch(['node keys keys.in', 'node synth audio.voice', 'node kit audio.drums', 'node out audio.out', 'wire keys.notes -> synth.notes', 'wire synth.audio -> out.audio', 'wire kit.audio -> out.audio']);
}));
afterEach(() => { act(closePatch); });

describe('the track of a lane', () => {
    it('is the first one when that is what was played', () => {
        const kept = keep('keys');
        expect(tracks().map(({ id, ref }) => [id, ref])).toEqual([[kept, 'synth']]);
    });

    it('goes with what was kept: one undo leaves no empty track, and a redo brings it back', () => {
        keep('kit');
        act(() => { useHistoryStore.getState().undo(); });
        expect(tracks()).toEqual([]);
        act(() => { useHistoryStore.getState().redo(); });
        expect(tracks().map(({ ref }) => ref)).toEqual(['synth', 'kit']);
        // Undone, the song begins again as if for the first time.
        act(() => { useHistoryStore.getState().undo(); });
        keep('keys');
        expect(tracks().map(({ ref }) => ref)).toEqual(['synth']);
    });

    it('comes under the lane that was there, which stays', () => {
        const kept = keep('kit');
        expect(tracks().map(({ ref }) => ref)).toEqual(['synth', 'kit']);
        expect(tracks()[1]!.id).toBe(kept);
    });

    it('is the only one where nothing else is played', () => {
        act(() => { showPatch(['node kit audio.drums', 'node out audio.out', 'wire kit.audio -> out.audio']); });
        keep('kit');
        expect(tracks().map(({ ref }) => ref)).toEqual(['kit']);
    });

    it('plays its card from the first moment, before the engine lists it in the song', () => {
        keep('kit');
        const song = useArrangementStore.getState().arrangement!;
        expect(song.graph.nodes).toEqual([]);
        expect(song.tracks.map((track) => trackIsBound(song, track))).toEqual([true, true]);
        expect(trackIsBound(song, { id: 'gone', ref: 'gone' })).toBe(false);
    });
});

describe('a track asked for', () => {
    const chosen = () => useEditingContextStore.getState().viewports.arrangement.selection.trackIds;

    it('comes under the lane that was there, with an instrument of its own, and is chosen', () => {
        act(() => addTrack({ name: 'Piano', voice: 'instrument.piano' }));
        const [first, second] = tracks();
        expect(tracks()).toHaveLength(2);
        expect([first!.ref, first!.voice]).toEqual(['synth', undefined]);
        expect([second!.name, second!.voice]).toEqual(['Piano', 'instrument.piano']);
        expect(chosen()).toEqual([tracks()[1]!.id]);
    });

    it('is one step of undo, and the empty timeline is there again', () => {
        act(() => addTrack({ name: 'Piano', voice: 'instrument.piano' }));
        act(() => { useHistoryStore.getState().undo(); });
        expect(tracks()).toEqual([]);
    });

    it('opens the timeline, where it is', () => {
        act(() => useUiViewStore.getState().setDockOpen(false));
        act(() => addTrack({ name: 'Piano', voice: 'instrument.piano' }));
        expect(useUiViewStore.getState().dockOpen).toBe(true);
    });

    it('can be of a card on the canvas', () => {
        act(() => addTrack({ card: 'kit' }));
        expect(tracks().map(({ ref, voice }) => [ref, voice])).toEqual([['synth', undefined], ['kit', undefined]]);
        expect(chosen()).toEqual([tracks()[1]!.id]);
    });
});
