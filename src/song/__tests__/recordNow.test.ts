import { act } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { closePatch, showPatch } from '../../core/__tests__/corePatch';
import { useArrangementStore } from '../../store/arrangementStore';
import { useGraphStore } from '../../store/graphStore';
import { emptySong } from '../emptySong';
import { useInk } from '../ink';
import { readyFor, recordNow } from '../recordNow';
import { Take } from '../soundInk';

describe('recordNow', () => {
    const record = vi.fn(async () => undefined);
    beforeEach(() => {
        record.mockClear();
        useArrangementStore.getState().setArrangement(null);
        useArrangementStore.setState({ armedTrackIds: [], isRecording: false, record });
    });

    it('with no song starts one, arms its track and records', () => {
        recordNow();
        const state = useArrangementStore.getState();
        expect(state.arrangement?.tracks).toHaveLength(1);
        expect(state.armedTrackIds).toEqual(['track-1']);
        expect(record).toHaveBeenCalledOnce();
    });

    it('takes what the hands play, not a track that was left armed', () => {
        const song = emptySong();
        useArrangementStore.getState().setArrangement({ ...song, tracks: [...song.tracks, { id: 'track-2', ref: 'track-2', clips: [] }] });
        useArrangementStore.setState({ armedTrackIds: ['track-2'] });
        recordNow();
        expect(useArrangementStore.getState().armedTrackIds).toEqual(['track-1']);
        expect(record).toHaveBeenCalledOnce();
    });

    it('takes the track that was made ready for it, once', () => {
        const song = emptySong();
        useArrangementStore.getState().setArrangement({ ...song, tracks: [...song.tracks, { id: 'track-2', ref: 'track-2', clips: [] }] });
        useArrangementStore.setState({ armedTrackIds: ['track-2'] });
        readyFor('track-2');
        recordNow();
        expect(useArrangementStore.getState().armedTrackIds).toEqual(['track-2']);
        recordNow();
        expect(useArrangementStore.getState().armedTrackIds).toEqual(['track-1']);
    });

    describe('with instruments on the canvas', () => {
        const PATCH = ['node keys keys.in', 'node pads midi.in', 'node piano audio.voice', 'node strings audio.voice', 'node kit audio.drums', 'node out audio.out', 'wire piano.audio -> out.audio', 'wire strings.audio -> out.audio', 'wire kit.audio -> out.audio'];
        const play = (...wires: string[]) => act(() => showPatch([...PATCH, ...wires.map((wire) => `wire ${wire}`)]));
        /** What the armed tracks play, and all the tracks there are. */
        const taken = () => {
            const { arrangement, armedTrackIds } = useArrangementStore.getState();
            return [arrangement!.tracks.filter(({ id }) => armedTrackIds.includes(id!)).map(({ ref }) => ref), arrangement!.tracks.map(({ ref }) => ref)];
        };
        afterEach(() => { act(closePatch); });

        it('takes what the hands play now, never over the part of what they played before', () => {
            play('keys.notes -> piano.notes');
            recordNow();
            expect(taken()).toEqual([['piano'], ['piano']]);
            play('keys.notes -> strings.notes');
            recordNow();
            expect(taken()).toEqual([['strings'], ['piano', 'strings']]);
            play('keys.notes -> piano.notes');
            recordNow();
            expect(taken()).toEqual([['piano'], ['piano', 'strings']]);
            expect(record).toHaveBeenCalledTimes(3);
        });

        it('takes both hands where both have a track, and arms what is named alone', () => {
            play('keys.notes -> piano.notes', 'pads.pads -> kit.notes');
            recordNow('kit');
            expect(taken()).toEqual([['kit'], ['piano', 'kit']]);
            recordNow();
            expect(taken()[0]).toEqual(['piano', 'kit']);
        });

        it('takes the microphone where nothing is played by hand, with no empty track beside it', () => {
            act(() => showPatch(['node mic audio.in', 'node other audio.in', 'node out audio.out']));
            recordNow();
            expect(taken()).toEqual([['mic'], ['mic']]);
        });

        it('takes a microphone that was chosen or sung into last with what the hands play, and else leaves it out', () => {
            act(() => showPatch([...PATCH, 'node mic audio.in', 'wire keys.notes -> piano.notes']));
            recordNow();
            expect(taken()).toEqual([['piano'], ['piano']]);
            useGraphStore.setState({ selectedNodeIds: new Set(['mic']) });
            recordNow();
            expect(taken()).toEqual([['piano', 'mic'], ['piano', 'mic']]);
            useGraphStore.setState({ selectedNodeIds: new Set() });
            recordNow();
            expect(taken()[0]).toEqual(['piano']);
            useInk.getState().sound('mic', new Take(48_000, 1, 0, 0), 0, { tick: 0, rolling: true, ticksPerMs: 2 });
            recordNow();
            expect(taken()[0]).toEqual(['piano', 'mic']);
            useInk.getState().clear();
            recordNow('mic');
            expect(taken()[0]).toEqual(['mic']);
        });

        it('leaves alone what a hand armed, whatever is played', () => {
            play('keys.notes -> piano.notes');
            recordNow('strings');
            const [piano] = useArrangementStore.getState().arrangement!.tracks;
            useArrangementStore.setState({ armedTrackIds: [piano!.id!, 'by-hand'] });
            recordNow();
            expect(useArrangementStore.getState().armedTrackIds).toEqual([piano!.id!, 'by-hand']);
        });
    });
});
