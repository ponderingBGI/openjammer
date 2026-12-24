/**
 * W6-T / F1: the transport has ONE gesture, and it is play or stop.
 *
 * Stop puts the playhead back at once where a hand last placed it, so hearing
 * a bar again is Space, Space. There is no second Stop and nothing to arm.
 * These tests drive the call that Space and the play button make
 * (`toggleCoreTransport`), not `play()` and `stop()` themselves, so the
 * decision tested is the one a hand gets.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setSongTransportDriver, useArrangementStore, type SongTransportDriver } from '../arrangementStore';
import { useCoreLive } from '../../core/coreLiveStore';
import { toggleCoreTransport } from '../../core/coreTransport';
import type { Arrangement } from '../../song/types';

vi.mock('../../utils/log', () => ({ logger: () => ({ warn: vi.fn(), error: vi.fn(), info: vi.fn(), debug: vi.fn() }) }));

/** The song's transport (the core's), faked: it plays nothing and says what it was asked. */
const core = {
    play: vi.fn(),
    pause: vi.fn(),
    seek: vi.fn(),
    loop: vi.fn(),
    lacks: vi.fn(() => 'lacks'),
};

/** 120 BPM at PPQ 960 and 48 kHz: one tick is exactly 25 samples. */
const SAMPLES_PER_TICK = 25;
const PPQ = 960;
const BAR = 4 * PPQ;
/** Bar 5 starts after four bars. */
const BAR_5 = 4 * BAR;
/** Somewhere later, so "where it was" is not "where it was placed". */
const LATER = BAR_5 + BAR;

const seed: Arrangement = {
    name: 'transport gesture',
    tempoBpm: 120,
    ppq: PPQ,
    graph: { nodes: [{ ref: 'keys', type: 'keys' }, { ref: 'spk', type: 'speaker' }], connections: [{ from: 'keys', to: 'spk' }] },
    sources: { midi: { id: 'midi', kind: 'midi', name: 'MIDI', lengthTick: 40_000, notes: [{ tick: 0, durTick: 480, pitch: 60 }] } },
    tracks: [{ ref: 'keys', name: 'Keys', clips: [{ sourceId: 'midi', startTick: 0, lengthTick: 40_000 }] }],
};

const store = () => useArrangementStore.getState();
/** The gesture a hand actually makes. */
const press = () => toggleCoreTransport(null);
/** The engine's frame, as the driver's owner hands it to the store. */
const acknowledge = (tick: number, motion: number) =>
    store().receiveTransportFrame({ sample: tick * SAMPLES_PER_TICK, tick, bar: 1, beat: 1, phase: 0, motion, rec: false, loop_on: false });

describe('W6-T F1: the transport gesture', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        setSongTransportDriver(core as unknown as SongTransportDriver);
        store().setArrangement(seed);
    });
    afterEach(() => {
        store().setArrangement(null);
        setSongTransportDriver(null);
        useCoreLive.setState({ audio: null, audioKnown: false });
    });

    it('plays, stops back where it was placed, and plays from there again', () => {
        store().seek(BAR_5);
        acknowledge(BAR_5, 0);

        press();
        expect(store().isPlaying, 'the first press plays').toBe(true);
        expect(core.play).toHaveBeenLastCalledWith(expect.anything(), BAR_5);

        acknowledge(LATER, 1);
        core.seek.mockClear();
        press();
        expect(store().isPlaying, 'the second press stops').toBe(false);
        expect(store().playheadTick, 'and the playhead is back at once').toBe(BAR_5);
        expect(core.pause).toHaveBeenCalledTimes(1);
        expect(core.seek).toHaveBeenCalledTimes(1);
        expect(core.seek).toHaveBeenLastCalledWith(expect.anything(), BAR_5);

        // Also before the engine has said that it is there.
        press();
        expect(store().isPlaying, 'the third press plays').toBe(true);
        expect(core.play).toHaveBeenCalledTimes(2);
        expect(core.play).toHaveBeenLastCalledWith(expect.anything(), BAR_5);
        expect(store().playOriginTick).toBe(BAR_5);
    });

    it('plays from a new place put there after a Stop', () => {
        store().seek(BAR_5);
        acknowledge(BAR_5, 0);
        press();
        acknowledge(LATER, 1);
        press();

        store().seek(BAR);
        acknowledge(BAR, 0);
        press();
        expect(core.play).toHaveBeenLastCalledWith(expect.anything(), BAR);
        expect(store().playOriginTick).toBe(BAR);
    });

    it('stops back at a place put there while it rolls', () => {
        press();
        acknowledge(LATER, 1);
        store().seek(BAR);
        acknowledge(BAR, 1);
        acknowledge(BAR_5, 1);

        press();
        expect(store().playheadTick).toBe(BAR);
        expect(core.seek).toHaveBeenLastCalledWith(expect.anything(), BAR);
    });

    it('begins a song on an empty timeline, from the place put there', () => {
        store().setArrangement(null);
        useCoreLive.setState({ audio: { muted: false } as never, audioKnown: true });
        store().seek(BAR_5);

        press();
        // With nothing to play on the canvas no track is made up.
        expect(store().arrangement?.tracks).toEqual([]);
        expect(store().isPlaying).toBe(true);
        expect(core.play).toHaveBeenLastCalledWith(expect.anything(), BAR_5);
    });
});
