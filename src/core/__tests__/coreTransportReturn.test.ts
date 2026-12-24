/**
 * The pill on the core with a song: a press while it plays stops it and puts
 * the playhead back where it was placed, and the next press plays from there.
 * The song's driver is asked, not the patch's transport. Without a song the
 * pill plays and pauses that transport where it is.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CoreSession } from '../CoreSession';
import { toggleCoreTransport, useCoreTransport } from '../coreTransport';
import { setSongTransportDriver, useArrangementStore, type SongTransportDriver } from '../../store/arrangementStore';
import type { Arrangement } from '../../song/types';

const status = (state: 'playing' | 'paused', position: number) => ({ node: 'clock', state, position, bar: 1, beat: 1, bpm: 120, meter: [4, 4] as [number, number], map: false, loop: false });

function fakeSession() {
    const said: string[] = [];
    const session = { transport: vi.fn(async (words: string) => { said.push(words); return { ok: true, lines: [], reasons: [] }; }) };
    return { session: session as unknown as CoreSession, said };
}

const song: Arrangement = { name: 'S', ppq: 960, tempoBpm: 120, timeSignature: [4, 4], graph: { nodes: [], connections: [] }, tracks: [{ id: 't', ref: 't', clips: [] }] };

describe('the core pill with a song', () => {
    let driver: SongTransportDriver;
    beforeEach(() => {
        driver = { play: vi.fn(), pause: vi.fn(), seek: vi.fn(), loop: vi.fn(), lacks: () => '' };
        setSongTransportDriver(driver);
        useArrangementStore.getState().setArrangement(song);
        vi.mocked(driver.pause).mockClear();
    });
    afterEach(() => {
        useArrangementStore.getState().setArrangement(null);
        setSongTransportDriver(null);
        useCoreTransport.setState({ node: null, status: null, asked: null, alone: false });
    });

    it('stops back where play started, then plays from there', () => {
        const { session, said } = fakeSession();
        // Rolling from beat 4, now at beat 6.
        useCoreTransport.setState({ node: 'clock', status: status('playing', 6), asked: null, alone: false });
        useArrangementStore.setState({ isPlaying: true, playOriginTick: 4 * 960, playheadTick: 6 * 960 });

        toggleCoreTransport(session);
        expect(driver.pause).toHaveBeenCalledTimes(1);
        expect(driver.seek).toHaveBeenCalledTimes(1);
        expect(driver.seek).toHaveBeenCalledWith(expect.anything(), 4 * 960);
        expect(useArrangementStore.getState().isPlaying).toBe(false);
        expect(useArrangementStore.getState().playheadTick).toBe(4 * 960);

        toggleCoreTransport(session);
        expect(driver.play).toHaveBeenCalledTimes(1);
        expect(driver.play).toHaveBeenCalledWith(expect.anything(), 4 * 960);
        expect(useArrangementStore.getState().isPlaying).toBe(true);
        expect(said).toEqual([]);
    });

    it('plays at once from where the playhead stands when nothing plays', () => {
        const { session, said } = fakeSession();
        useCoreTransport.setState({ node: 'clock', status: status('paused', 6), asked: null, alone: false });
        useArrangementStore.setState({ playheadTick: 6 * 960, playOriginTick: 4 * 960 });
        toggleCoreTransport(session);
        expect(driver.play).toHaveBeenCalledWith(expect.anything(), 6 * 960);
        expect(driver.seek).not.toHaveBeenCalled();
        expect(said).toEqual([]);
    });

    it('without a song plays and pauses the patch\'s transport where it is', () => {
        const { session, said } = fakeSession();
        useArrangementStore.getState().setArrangement(null);
        vi.mocked(driver.pause).mockClear();
        useCoreTransport.setState({ node: 'clock', status: status('playing', 6), asked: null, alone: false });
        toggleCoreTransport(session);
        toggleCoreTransport(session);
        expect(said).toEqual(['pause', 'play']);
        expect(useArrangementStore.getState().arrangement).toBeNull();
        for (const asked of [driver.play, driver.pause, driver.seek]) expect(asked).not.toHaveBeenCalled();
    });
});
