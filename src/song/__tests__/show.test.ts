/**
 * A loop played like a show is remembered round by round, and a roll at its
 * end holds it until someone pulls it out.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setSongTransportDriver, useArrangementStore } from '../../store/arrangementStore';
import { useHistoryStore } from '../../store/historyStore';
import { useUiViewStore } from '../../store/uiViewStore';
import { setTrackParamSource, trackOutputParams, type AddressableParam } from '../automation';
import { followShow, pullOut, useShow } from '../show';
import { buildTempoMap, tickToSample } from '../tempoMap';
import { dialTurned, dropMove, followHands } from '../turns';
import type { Arrangement, ArrangementClip } from '../types';
import type { Verb } from '../verbs';

/** 120 bpm at 960 ticks a beat: a bar in 2 s. */
const BAR = 3840;
const STEP = 60;
const CUTOFF: AddressableParam = { ref: 'filter.cutoff', id: 0, name: 'cutoff', min: 0, max: 1, default: 0, label: { group: 'Filter', name: 'cutoff' } };

const song = (startTick = 0, endTick = 2 * BAR): Arrangement => ({
    name: 'Song', tempoBpm: 120, ppq: 960, timeSignature: [4, 4], graph: { nodes: [], connections: [] },
    sources: Object.fromEntries(['drums', 'bass'].map((id) => [`s-${id}`, { id: `s-${id}`, kind: 'midi' as const, name: id, lengthTick: 2 * BAR, notes: [{ id: `n-${id}`, tick: 0, durTick: 240, pitch: 40, vel: 90 }] }])),
    tracks: ['drums', 'bass'].map((id) => ({ id, ref: id, name: id, clips: [{ id: `c-${id}`, sourceId: `s-${id}`, startTick: 0, lengthTick: 2 * BAR }] })),
    locations: [{ id: 'loop', name: 'Loop', kind: 'loop', startTick, endTick }],
});

const store = () => useArrangementStore.getState();
const say = (tick: number, motion = 1) => {
    const { arrangement, loopEnabled, receiveTransportFrame } = store();
    receiveTransportFrame({ tick, sample: tickToSample(buildTempoMap(arrangement!), tick), bar: 1, beat: 1, phase: 0, motion, rec: false, loop_on: loopEnabled });
};
/** The song goes on from `from` to `to`. */
const roll = (from: number, to: number) => {
    if (!store().isPlaying) store().play(from);
    for (let tick = from; tick < to; tick += STEP) say(tick);
};
const stop = () => { store().stop(); say(0, 0); };
const round = (times = 1) => { for (; times > 0; times--) roll(0, 2 * BAR); };
const mute = (trackId: string, on: boolean) => store().apply({ kind: 'setTrackMute', trackId, mute: on });
const rounds = () => useShow.getState().show?.rounds ?? 0;
const unroll = (count?: number) => store().apply([{ kind: 'compound', verbs: pullOut(store().arrangement!, count) } as Verb]);
const clipsOf = (id: string): ArrangementClip[] => store().arrangement!.tracks.find((track) => track.id === id)!.clips;
/** Where the clips of a track lie, in bars. */
const bars = (id: string) => clipsOf(id).map(({ startTick, lengthTick }) => [startTick / BAR, lengthTick / BAR]).sort((a, b) => a[0]! - b[0]!);

let unfollow: Array<() => void> = [];
beforeEach(() => {
    setSongTransportDriver({ play: vi.fn(), pause: vi.fn(), seek: vi.fn(), loop: vi.fn(), lacks: () => '' });
    setTrackParamSource((_song, track) => [...trackOutputParams(track), ...(track.id === 'bass' ? [CUTOFF] : [])]);
    useUiViewStore.setState({ dockOpen: true, surface: 'canvas' });
    store().setArrangement(song());
    useArrangementStore.setState({ playheadTick: 0, playOriginTick: 0, transportPending: null, pendingSeekSample: null, isPlaying: false, isRecording: false, transportMotion: 0, loopEnabled: true, loopOn: true, armedTrackIds: [] });
    useHistoryStore.getState().clear();
    unfollow = [followHands(), followShow()];
});
afterEach(() => {
    for (const off of unfollow) off();
    dropMove();
    setTrackParamSource(null);
    store().setArrangement(null);
    setSongTransportDriver(null);
});

describe('a loop that is played', () => {
    it('is no show while someone only listens', () => {
        round(5);
        stop();
        expect(rounds()).toBe(0);
    });

    it('is one from the first thing done on, with the round before it', () => {
        round(3);
        roll(0, BAR);
        mute('bass', true);
        roll(BAR, 2 * BAR);
        expect(rounds()).toBe(2);
        round(2);
        say(0);
        expect(rounds()).toBe(4);
        unroll();
        expect(bars('drums')).toEqual([[0, 8]]);
        expect(bars('bass')).toEqual([[0, 2], [2, 1]]);
    });

    it('has what was done right where it comes round in the round that is heard, before the engine told of it', () => {
        mute('bass', true);
        round();
        const { currentTick } = store();
        useArrangementStore.setState({ currentTick: () => 4 });
        mute('bass', false);
        useArrangementStore.setState({ currentTick });
        // The engine is a little behind the clock.
        say(2 * BAR - 10);
        round(2);
        say(0);
        expect(rounds()).toBe(3);
        unroll();
        expect(bars('bass')).toEqual([[2, 4]]);
    });

    it('has no more rounds for a playhead that is told a hair back', () => {
        round();
        mute('bass', true);
        for (let at = 0; at < 2; at++) {
            roll(0, BAR);
            say(BAR - 68);
            roll(BAR, 2 * BAR);
        }
        say(60);
        say(52);
        roll(120, 1.5 * BAR);
        expect(rounds()).toBe(4);
    });

    it('puts a mute that came a moment late on the beat', () => {
        round();
        roll(0, 960 + 180);
        mute('drums', true);
        roll(960 + 180, 2 * BAR);
        round();
        mute('drums', false);
        round();
        unroll();
        expect(bars('drums')).toEqual([[0, 2], [2, 0.25], [6, 2]]);
    });

    it('lets a long tail go in which nothing was done', () => {
        round();
        mute('bass', true);
        round(12);
        // The one it was done in, at its very end, and four more.
        expect(rounds()).toBe(5);
    });

    it('stays when it is stopped, listened to again and added to', () => {
        round();
        mute('bass', true);
        round(2);
        stop();
        expect(rounds()).toBe(3);
        round(3);
        stop();
        expect(rounds()).toBe(3);
        round();
        mute('bass', false);
        round();
        expect(rounds()).toBe(5);
        unroll(3);
        expect(bars('bass')).toEqual([[4, 2]]);
    });

    it('is another one for another stretch, once something is done there', () => {
        round();
        mute('bass', true);
        round(2);
        store().apply({ kind: 'setLoopRange', location: { id: 'loop', name: 'Loop', kind: 'loop', startTick: 0, endTick: BAR } });
        expect(pullOut(store().arrangement!)).toEqual([]);
        for (let i = 0; i < 3; i++) roll(0, BAR);
        expect(useShow.getState().show).toMatchObject({ endTick: 2 * BAR });
        mute('bass', false);
        roll(0, BAR);
        expect(useShow.getState().show).toMatchObject({ startTick: 0, endTick: BAR, rounds: 3 });
    });

    it('has what a hand turned, where it turned it', () => {
        round(2);
        roll(0, BAR);
        window.dispatchEvent(new Event('pointerdown'));
        dialTurned('filter', { cutoff: 0.8 }, { cutoff: 0.2 });
        window.dispatchEvent(new Event('pointerup'));
        roll(BAR, 2 * BAR);
        round();
        say(0);
        expect(rounds()).toBe(3);
        unroll();
        const lane = store().arrangement!.tracks[1]!.automation![0]!;
        expect(lane.ref).toBe('filter.cutoff');
        const value = (tick: number) => lane.points.filter((point) => point.tick <= tick).at(-1)!.value;
        expect(value(2.5 * BAR)).toBeCloseTo(0.2);
        expect(value(5 * BAR)).toBeCloseTo(0.8);
    });

    it('has it however far a hand pulls, also when what is pulled out already moves that dial', () => {
        round();
        for (const [value, before] of [[0.8, 0.2], [0.4, 0.8]] as const) {
            roll(0, BAR);
            window.dispatchEvent(new Event('pointerdown'));
            dialTurned('filter', { cutoff: value }, { cutoff: before });
            window.dispatchEvent(new Event('pointerup'));
            roll(BAR, 2 * BAR);
        }
        const loop = store().arrangement!;
        const lines = () => store().arrangement!.tracks[1]!.automation?.length ?? 0;
        store().beginGesture('Unroll the loop');
        for (const count of [2, 3, 2, 3]) {
            store().previewGesture([{ kind: 'compound', verbs: pullOut(loop, count) }]);
            expect(lines()).toBe(1);
        }
        store().commitGesture();
        expect(lines()).toBe(1);
    });
});

describe('a show pulled out', () => {
    const played = () => {
        round();
        mute('bass', true);
        round();
        mute('bass', false);
        round();
        roll(0, 600);
    };

    it('is in the song in one step, and undone it is back in its roll', () => {
        played();
        const before = store().arrangement!;
        expect(rounds()).toBe(3);
        const { cursor } = useHistoryStore.getState();
        unroll();
        expect(useHistoryStore.getState().cursor).toBe(cursor + 1);
        expect(store().arrangement!.locations).toEqual([expect.objectContaining({ kind: 'loop', endTick: 6 * BAR })]);
        roll(4 * BAR + 600, 4 * BAR + 1200);
        useHistoryStore.getState().undo();
        expect(store().arrangement!.locations).toEqual(before.locations);
        expect(bars('bass')).toEqual([[0, 2]]);
        expect(useShow.getState().show).toMatchObject({ endTick: 2 * BAR, rounds: 3 });
        expect(pullOut(store().arrangement!).length).toBeGreaterThan(0);
    });

    it('has nothing of being pulled out in it: the round that went on then is as it was', () => {
        played();
        roll(600, 1.5 * BAR);
        mute('bass', true);
        roll(1.5 * BAR, 1.75 * BAR);
        // Laid out, the bass is on again, with gaps where it was silent.
        const before = pullOut(store().arrangement!);
        store().beginGesture('Unroll the loop');
        unroll(2);
        store().commitGesture();
        expect(store().arrangement!.tracks[1]!.mute).toBeFalsy();
        useHistoryStore.getState().undo();
        unroll();
        const all = bars('bass');
        store().setArrangement(song());
        store().apply([{ kind: 'compound', verbs: before }]);
        expect(all).toEqual(bars('bass'));
        expect(all.at(-1)).toEqual([6, 1.5]);
    });

    it('ends in the loop as it is now', () => {
        played();
        stop();
        store().apply({ kind: 'trimClipEnd', clipId: 'c-drums', endTick: BAR });
        unroll();
        expect(bars('drums')).toEqual([[0, 4], [4, 1]]);
    });
});
