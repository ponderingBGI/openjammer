import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';
import { songId } from '../../../core/coreSongNotes';
import { emptySong } from '../../../song/emptySong';
import type { ArrangementTrack } from '../../../song/types';
import { useArrangementStore } from '../../../store/arrangementStore';
import { emptySelection, useEditingContextStore } from '../../../store/editingContextStore';
import { cardsOfTrack, useCardLane } from '../cardLanes';
import { trackTint } from '../trackTint';

const clip = (id: string) => ({ id, sourceId: 's', startTick: 0, lengthTick: 960 });
const BASS: ArrangementTrack = { id: 'low', ref: 'bass', name: 'Low end', color: 'amber', clips: [clip('riff')] };
const KEYS: ArrangementTrack = { id: 'high', ref: 'synth', name: 'Synth', also: ['strings'], clips: [clip('tune')] };
const choose = (selection: Parameters<ReturnType<typeof useEditingContextStore.getState>['setSelection']>[1]) => act(() => useEditingContextStore.getState().setSelection('arrangement', selection));

describe('a card and its lane', () => {
    beforeEach(() => {
        useArrangementStore.getState().setArrangement({ ...emptySong('Synth', 'synth'), tracks: [BASS, KEYS] });
        useEditingContextStore.getState().putSelection('arrangement', emptySelection());
    });

    it('have one colour, on every card the track is played by', () => {
        expect(cardsOfTrack(KEYS)).toEqual([songId('high'), 'synth', 'strings']);
        const tint = (card: string) => renderHook(() => useCardLane(card)).result.current.tint;
        expect(tint('bass')).toBe(trackTint(BASS));
        expect([tint('synth'), tint('strings')]).toEqual([trackTint(KEYS), trackTint(KEYS)]);
        expect(tint('speaker')).toBeUndefined();
    });

    it('have none when two tracks play the card, for it would have to be both', () => {
        const { result } = renderHook(() => useCardLane('bass'));
        act(() => { useArrangementStore.getState().apply([{ kind: 'addTrack', index: 2, track: { id: 'more', ref: 'bass', clips: [] } }]); });
        expect(result.current.tint).toBeUndefined();
    });

    it('are chosen together, by the lane or by a clip in it, and one lane at a time', () => {
        const bass = renderHook(() => useCardLane('bass')).result;
        const synth = renderHook(() => useCardLane('synth')).result;
        const chosen = () => [bass.current.chosen, synth.current.chosen];
        expect(chosen()).toEqual([false, false]);
        choose({ clipIds: ['riff', 'tune'] });
        expect(chosen()).toEqual([true, true]);
        choose({ trackIds: ['high'] });
        expect(chosen()).toEqual([false, true]);
        choose({ clipIds: ['riff'] });
        expect(chosen()).toEqual([true, false]);
    });
});
