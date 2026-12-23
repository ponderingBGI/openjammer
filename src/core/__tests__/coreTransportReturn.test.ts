/**
 * The pill on the core with a song: a press after a pause goes back to where
 * play started, as the arrangement's Space does, and the press after that
 * plays. Without a song the pill plays and pauses, as before.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CoreSession } from '../CoreSession';
import { toggleCoreTransport, useCoreTransport } from '../coreTransport';
import { setSongTransportDriver, stopReturnsToOrigin, useArrangementStore, type SongTransportDriver } from '../../store/arrangementStore';
import type { Arrangement } from '../../song/types';

const status = (state: 'playing' | 'paused', position: number) => ({ node: 'clock', state, position, bar: 1, beat: 1, bpm: 120, meter: [4, 4] as [number, number], map: false });

function fakeSession() {
    const said: string[] = [];
    const session = { transport: vi.fn(async (words: string) => { said.push(words); return { ok: true, lines: [], reasons: [] }; }) };
    return { session: session as unknown as CoreSession, said };
}

const song = { ppq: 960, tempoBpm: 120, timeSignature: [4, 4], tracks: [], clips: [], sources: [], graph: { nodes: [], connections: [] } } as unknown as Arrangement;

describe('the core pill with a song', () => {
    let driver: SongTransportDriver;
    beforeEach(() => {
        driver = { play: vi.fn(), pause: vi.fn(), seek: vi.fn(), loop: vi.fn(), lacks: () => '' };
        setSongTransportDriver(driver);
        useArrangementStore.setState({ arrangement: song, isPlaying: false, transportPending: null, playheadTick: 0, playOriginTick: 0, returnToOriginArmed: false });
    });
    afterEach(() => {
        setSongTransportDriver(null);
        useCoreTransport.setState({ node: null, status: null, asked: null, alone: false });
    });

    it('pauses, then returns to where play started, then plays', () => {
        const { session, said } = fakeSession();
        // Rolling from beat 4, now at beat 6.
        useCoreTransport.setState({ node: 'clock', status: status('playing', 6), asked: null, alone: false });
        useArrangementStore.setState({ isPlaying: true, playOriginTick: 4 * 960, playheadTick: 6 * 960 });

        toggleCoreTransport(session);
        expect(said).toEqual(['pause']);
        // The engine says it paused where it stood.
        useCoreTransport.setState({ status: status('paused', 6), asked: null, alone: false });
        useArrangementStore.setState({ isPlaying: false });
        expect(stopReturnsToOrigin()).toBe(true);

        toggleCoreTransport(session);
        expect(driver.seek).toHaveBeenCalledWith(song, 4 * 960);
        expect(said).toEqual(['pause']);
        expect(stopReturnsToOrigin()).toBe(false);

        // Back where it started: the next press plays.
        useArrangementStore.setState({ playheadTick: 4 * 960, transportPending: null });
        toggleCoreTransport(session);
        expect(said).toEqual(['pause', 'play']);
    });

    it('plays at once when nothing has paused it here', () => {
        const { session, said } = fakeSession();
        useCoreTransport.setState({ node: 'clock', status: status('paused', 6), asked: null, alone: false });
        useArrangementStore.setState({ playheadTick: 6 * 960, playOriginTick: 4 * 960 });
        toggleCoreTransport(session);
        expect(said).toEqual(['play']);
        expect(driver.seek).not.toHaveBeenCalled();
    });
});
