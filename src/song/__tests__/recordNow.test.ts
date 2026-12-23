import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useArrangementStore } from '../../store/arrangementStore';
import { emptySong } from '../emptySong';
import { recordNow } from '../recordNow';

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

    it('leaves a track that is armed armed, alone', () => {
        const song = emptySong();
        useArrangementStore.getState().setArrangement({ ...song, tracks: [...song.tracks, { id: 'track-2', ref: 'track-2', clips: [] }] });
        useArrangementStore.setState({ armedTrackIds: ['track-2'] });
        recordNow();
        expect(useArrangementStore.getState().armedTrackIds).toEqual(['track-2']);
        expect(record).toHaveBeenCalledOnce();
    });
});
