import { beforeEach, describe, expect, it, vi } from 'vitest';

const harness = vi.hoisted(() => ({
    state: { arrangement: {} as object, isPlaying: false },
    coreAudition: null as null | ((trackId: string, pitch: number, velocity: number, on: boolean) => void),
}));

vi.mock('../../../store/arrangementStore', () => ({
    useArrangementStore: { getState: () => harness.state },
    songTransportAudition: () => harness.coreAudition ?? undefined,
}));

import {
    auditionPianoRollNote,
    cancelPianoRollAuditions,
    releasePianoRollAudition,
} from '../actions';

describe('piano-roll audition ownership', () => {
    const core = vi.fn();

    beforeEach(() => {
        cancelPianoRollAuditions();
        core.mockReset();
        harness.state.arrangement = { tracks: [{ id: 'bass', ref: 'bass-voice' }] };
        harness.state.isPlaying = false;
        harness.coreAudition = core;
    });

    it('tokenizes overlapping voices so each note-on receives exactly one note-off', () => {
        const first = auditionPianoRollNote('bass-voice', 60, 96, 'on');
        const second = auditionPianoRollNote('bass-voice', 60, 80, 'on');
        expect(first).not.toBeNull();
        expect(second).not.toBeNull();
        expect(second).not.toBe(first);

        releasePianoRollAudition(second!);
        auditionPianoRollNote('bass-voice', 60, 23, 'off');
        releasePianoRollAudition(second!);

        expect(core.mock.calls).toEqual([
            ['bass', 60, 48, true],
            ['bass', 60, 48, true],
            ['bass', 60, 0, false],
            ['bass', 60, 0, false],
        ]);
    });

    it('releases a sounding audition after playback starts, and starts none while playing', () => {
        const token = auditionPianoRollNote('bass-voice', 64, 40, 'on');
        harness.state.isPlaying = true;

        releasePianoRollAudition(token!);
        expect(auditionPianoRollNote('bass-voice', 65, 40, 'on')).toBeNull();

        expect(core.mock.calls).toEqual([
            ['bass', 64, 40, true],
            ['bass', 64, 0, false],
        ]);
    });

    it('cancels every sounding voice on close, once', () => {
        auditionPianoRollNote('bass-voice', 67, 96, 'on');
        auditionPianoRollNote('bass-voice', 69, 96, 'on');
        cancelPianoRollAuditions();
        cancelPianoRollAuditions();

        expect(core.mock.calls).toEqual([
            ['bass', 67, 48, true],
            ['bass', 69, 48, true],
            ['bass', 67, 0, false],
            ['bass', 69, 0, false],
        ]);
    });

    it('sounds the key through the track, by ref or by id; a track the song does not hold sounds nothing', () => {
        const first = auditionPianoRollNote('bass-voice', 60, 96, 'on');
        const second = auditionPianoRollNote('bass', 62, 30, 'on');
        releasePianoRollAudition(first!);
        auditionPianoRollNote('bass', 62, 0, 'off');
        releasePianoRollAudition(first!);
        expect(auditionPianoRollNote('gone', 60, 96, 'on')).toBeNull();
        expect(second).not.toBe(first);
        expect(core.mock.calls).toEqual([
            ['bass', 60, 48, true],
            ['bass', 62, 30, true],
            ['bass', 60, 0, false],
            ['bass', 62, 0, false],
        ]);
    });

    it('sounds nothing before the engine plays the song', () => {
        harness.coreAudition = null;
        expect(auditionPianoRollNote('bass-voice', 60, 96, 'on')).toBeNull();
        expect(core).not.toHaveBeenCalled();
    });
});
