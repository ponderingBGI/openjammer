/**
 * L right after something was played closes the loop around it, and it goes on
 * in time; the first beat there is sets the tempo.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { attachCoreInk } from '../../core/coreInk';
import { useCoreClock } from '../../core/coreClock';
import { useCoreLink } from '../../core/coreLink';
import type { CoreSession } from '../../core/CoreSession';
import { CORE_KIND_KEY } from '../../core/nodeKeys';
import { docFromLines } from '../../core/protocol';
import type { Connection, GraphNode } from '../../engine/types';
import { setSongTransportDriver, useArrangementStore, type SongTransportDriver } from '../../store/arrangementStore';
import { useEditingContextStore } from '../../store/editingContextStore';
import { useGraphStore } from '../../store/graphStore';
import { useHistoryStore } from '../../store/historyStore';
import { useUiViewStore } from '../../store/uiViewStore';
import { loopFromSelection } from '../editingActions';
import { useInk } from '../ink';
import { barsPlayed, beatHeard, beatLength, oneRound, roundByHand, tempoOf } from '../loopInk';
import { buildTempoMap, tickToSample } from '../tempoMap';
import { timebase } from '../time';
import type { Arrangement, ArrangementClip, MidiSource } from '../types';

/** 120 bpm at 960 ticks a beat: 1.92 ticks a millisecond, a bar in 2 s. */
const BAR = 3840;
const PER_MS = 1.92;

describe('the bars that were played', () => {
    const of = (ticks: number[], now: number) => barsPlayed(ticks.map((tick) => ({ tick, pitch: 36 })), now, timebase({ ppq: 960, tempoBpm: 120 }), PER_MS);

    it('go from the bar of the first stroke to the end of the bar of the last', () => {
        expect(of([BAR, BAR + 960, 2 * BAR + 2880], 3 * BAR + 100)).toEqual([BAR, 3 * BAR]);
        expect(of([BAR + 1920, 2 * BAR + 2880], 3 * BAR + 5000)).toEqual([BAR, 3 * BAR]);
    });

    it('take a first stroke a little early as on the bar', () => {
        expect(of([BAR - 100, BAR + 2880], 2 * BAR)).toEqual([BAR, 2 * BAR]);
    });

    it('end where the last stroke is only the next first beat', () => {
        expect(of([BAR, BAR + 2880, 2 * BAR + 40], 2 * BAR + 300)).toEqual([BAR, 2 * BAR]);
        expect(of([BAR, BAR + 2880, 2 * BAR + 40, 2 * BAR + 1000], 3 * BAR)).toEqual([BAR, 3 * BAR]);
    });

    it('end at the bar line next to the key, when it comes before the last bar is over', () => {
        expect(of([BAR, 2 * BAR + 300], 2 * BAR + 700)).toEqual([BAR, 2 * BAR]);
        expect(of([BAR, 2 * BAR + 300], 2 * BAR + 3000)).toEqual([BAR, 3 * BAR]);
        expect(of([BAR + 100], BAR + 400)).toEqual([BAR, 2 * BAR]);
    });
});

describe('the length of the first beat', () => {
    const strokes = [{ ms: 0, pitch: 36 }, { ms: 500, pitch: 38 }, { ms: 1000, pitch: 36 }, { ms: 1500, pitch: 38 }];

    it('is until the key', () => {
        expect(beatLength(strokes, 2010)).toBe(2010);
    });

    it('is until the first drum struck again together with the key', () => {
        expect(beatLength([...strokes, { ms: 1990, pitch: 36 }], 2040)).toBe(1990);
        expect(beatLength([...strokes, { ms: 1990, pitch: 38 }], 2040), 'another drum is no beginning').toBe(2040);
    });
});

describe('the tempo of the first beat', () => {
    it('makes it one, two, four or eight bars, whichever is played most', () => {
        expect(tempoOf(2000, 4, 120)).toEqual({ bpm: 120, bars: 1 });
        expect(tempoOf(4000, 4, 120)).toEqual({ bpm: 120, bars: 2 });
        expect(tempoOf(5333, 4, 120)).toEqual({ bpm: 90, bars: 2 });
        expect(tempoOf(8000, 4, 120)).toEqual({ bpm: 120, bars: 4 });
        expect(tempoOf(1600, 4, 120)).toEqual({ bpm: 150, bars: 1 });
    });

    it('stays near the tempo somebody set', () => {
        expect(tempoOf(2759, 4, 174)).toEqual({ bpm: 174, bars: 2 });
        expect(tempoOf(3000, 4, 70)).toEqual({ bpm: 80, bars: 1 });
    });

    it('is a whole number, and the one that was set when that is as good', () => {
        expect(tempoOf(1996, 4, 120).bpm).toBe(120);
        expect(tempoOf(2030, 4, 120).bpm).toBe(118);
        expect(tempoOf(2030, 4, 118.5).bpm).toBe(118.5);
    });

    it('is less than a bar where a whole one would be too fast for anybody', () => {
        expect(tempoOf(1000, 4, 120)).toEqual({ bpm: 120, bars: 0.5 });
        expect(tempoOf(1400, 4, 120)).toEqual({ bpm: 171, bars: 1 });
    });

    it('counts the beats of the bar', () => {
        expect(tempoOf(1500, 3, 120)).toEqual({ bpm: 120, bars: 1 });
    });
});

describe('one round', () => {
    const note = (pitch: number, tick: number, durTick = 100) => ({ pitch, vel: 100, tick, durTick });
    const of = (...notes: ReturnType<typeof note>[]) => oneRound(notes, BAR, PER_MS).map(({ pitch, tick, durTick }) => [pitch, tick, durTick]);

    it('takes what was struck early or late for the next one to its beginning', () => {
        expect(of(note(36, -50), note(38, 1920), note(40, BAR - 60), note(42, BAR + 30))).toEqual([[36, 0, 100], [40, 0, 100], [42, 30, 100], [38, 1920, 100]]);
    });

    it('leaves out a stroke that is there already', () => {
        expect(of(note(36, 0), note(36, BAR + 40))).toEqual([[36, 0, 100]]);
        expect(of(note(36, 0), note(36, BAR + 960))).toEqual([[36, 0, 100], [36, 960, 100]]);
    });

    it('ends a note where the round ends', () => {
        expect(of(note(36, BAR - 200, 900))).toEqual([[36, BAR - 200, 200]]);
    });
});

const node = (id: string, kind: string): [string, GraphNode] => [id, { id, type: 'core-kind', category: 'instruments', position: { x: 0, y: 0 }, data: { [CORE_KIND_KEY]: kind, name: id }, ports: [], parentId: null, childIds: [] } as unknown as GraphNode];
const wire = (from: string, to: string): [string, Connection] => [`${to}.notes`, { id: `${to}.notes`, sourceNodeId: from, sourcePortId: 'notes', targetNodeId: to, targetPortId: 'notes', type: 'control' }];

const said = new Map<string, (...words: string[]) => void>();
const session = {
    patch: docFromLines(['node keys keys.in', 'node pads keys.in', 'node synth audio.poly', 'node drums audio.poly', 'wire keys.notes -> synth.notes', 'wire pads.notes -> drums.notes']),
    on: (event: string, hear: (...words: string[]) => void) => { said.set(event, hear); return () => said.delete(event); },
} as unknown as CoreSession;

const bar = (id: string, startTick: number): ArrangementClip => ({ id, sourceId: `src-${id}`, startTick, lengthTick: BAR });
const songWith = (clips: ArrangementClip[] = []): Arrangement => ({
    name: 'Song', tempoBpm: 120, ppq: 960, timeSignature: [4, 4], graph: { nodes: [], connections: [] },
    tracks: [{ id: 'track-1', ref: 'synth', name: 'Synth', clips }],
    sources: Object.fromEntries(clips.map(({ sourceId }) => [sourceId, { id: sourceId, kind: 'midi' as const, name: 'Riff', notes: [], lengthTick: BAR }])),
});

const store = () => useArrangementStore.getState();
const notes = () => (store().arrangement?.tracks ?? []).flatMap((track) => track.clips).flatMap((clip) => {
    const source = store().arrangement!.sources![clip.sourceId]!;
    return source.kind === 'midi' ? source.notes.map((note) => [note.pitch, clip.startTick + note.tick]) : [];
});
const loop = () => {
    const range = store().arrangement?.locations?.find(({ kind }) => kind === 'loop');
    return range && [range.startTick, range.endTick, store().loopEnabled];
};

let driver: SongTransportDriver;
let detach = () => {};
let now = 0;
const strike = (key: number, ms = 100, keys = 'keys') => { said.get('noted')!(`note ${keys} on ${key} 0.8`); now += ms; said.get('noted')!(`note ${keys} off ${key}`); };
/** Strokes at so many milliseconds from now. */
const beat = (strokes: [ms: number, key: number, keys?: string][]) => {
    const zero = now;
    for (const [ms, key, keys] of strokes) { now = zero + ms; strike(key, 20, keys); }
    return zero;
};
const at = (tick: number) => {
    const { arrangement, loopEnabled, receiveTransportFrame } = store();
    receiveTransportFrame({ tick, sample: tickToSample(buildTempoMap(arrangement!), tick), bar: 1, beat: 1, phase: 0, motion: 1, rec: false, loop_on: loopEnabled });
};
const rollTo = (from: number, to: number) => { for (let tick = from; tick < to; tick += 33 * PER_MS) { at(tick); now += 33; } at(to); };

beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    // Later than any test before: what was chosen there was chosen earlier.
    now += 100_000;
    vi.spyOn(performance, 'now').mockImplementation(() => now);
    driver = { play: vi.fn(), pause: vi.fn(), seek: vi.fn(), loop: vi.fn(), comeRound: vi.fn(), lacks: () => '' };
    setSongTransportDriver(driver);
    store().setArrangement(null);
    useArrangementStore.setState({ playheadTick: 0, playOriginTick: 0, transportPending: null, pendingSeekSample: null, isPlaying: false, isRecording: false, transportMotion: 0, loopEnabled: false, loopOn: false, armedTrackIds: [] });
    useEditingContextStore.getState().clearSelection('arrangement');
    useHistoryStore.getState().clear();
    useUiViewStore.setState({ dockOpen: true });
    useInk.setState({ phrases: [], looked: {} });
    useGraphStore.setState({ nodes: new Map([node('keys', 'keys.in'), node('pads', 'keys.in'), node('synth', 'audio.poly'), node('drums', 'audio.poly')]), connections: new Map([wire('keys', 'synth'), wire('pads', 'drums')]) });
    detach = attachCoreInk(session);
});
afterEach(() => { detach(); setSongTransportDriver(null); vi.restoreAllMocks(); vi.useRealTimers(); });

describe('the beat that is heard in strokes', () => {
    const on = (bpm: number, beats: number[], jitter = 0) => beats.map((beat, i) => ({ ms: (beat * 60_000) / bpm + (i ? jitter * ((i * 7) % 3 - 1) : 0) }));
    it.each([
        ['a plain kick and snare', 120, [0, 1, 2, 3], 1],
        ['one that ends on the next one', 100, [0, 1, 2, 3, 4], 1],
        ['eighths', 84, [0, 0.5, 1, 1.5, 2, 2.5, 3, 3.5], 1],
        ['syncopes over two bars', 96, [0, 1, 1.75, 2.5, 3, 4, 5, 5.75, 6.5, 7], 2],
        ['four on the floor with offbeats', 128, [0, 0.5, 1, 1.5, 2, 2.5, 3, 3.5, 4, 4.5, 5, 5.5, 6, 6.5, 7, 7.5], 2],
        ['four rolled chords, two beats each', 93, [0, 0.03, 0.05, 2, 2.03, 4, 4.03, 6, 6.04], 2],
        ['quarters for five bars', 100, Array.from({ length: 20 }, (_, i) => i), 8],
        ['fast sixteenths', 110, [0, 0.25, 0.5, 0.75, 1, 1.5, 2, 2.25, 2.5, 3], 1],
    ])('is right for %s', (_, bpm, beats, bars) => {
        const heard = beatHeard(on(bpm, beats, 9), 4, 120)!;
        expect(Math.abs(heard.bpm / bpm - 1), `${heard.bpm}`).toBeLessThan(0.02);
        expect(heard.bars).toBe(bars);
    });

    it('is the tempo somebody set, where the strokes lie on it', () => {
        expect(beatHeard(on(90.4, [0, 1, 2, 3]), 4, 90)).toEqual({ bpm: 90, bars: 1 });
    });

    it('needs more than two strokes', () => {
        expect(beatHeard([{ ms: 0 }, { ms: 900 }], 4, 120)).toBeNull();
    });
});

describe('the round that was played while the song stands', () => {
    const four: [number, number][] = [[0, 36], [600, 38], [1200, 36], [1800, 38]];

    it('is found by its beat, from its first stroke, whenever it is asked for', () => {
        store().setArrangement(songWith());
        const since = beat(four);
        now += 9000;
        expect(roundByHand()).toMatchObject({ since, bpm: 100, bars: 1, played: 1, beats: 4, phrases: [expect.any(Number)] });
    });

    it('says how many of its bars were played', () => {
        store().setArrangement(songWith());
        beat([0, 1, 2, 3, 4].flatMap((n) => [0, 1, 1.5, 2, 3].map((at): [number, number] => [(n * 4 + at) * 600, 36])));
        expect(roundByHand()).toMatchObject({ bpm: 100, bars: 8, played: 5 });
    });

    it('is whole bars of the tempo a song has already', () => {
        store().setArrangement(songWith([bar('a', 4 * BAR)]));
        beat([...four, [2400, 36], [3000, 38]]);
        expect(roundByHand()).toMatchObject({ bpm: 120, bars: 2 });
    });

    it('is none where nothing was played, too little, or a loop has it already', () => {
        store().setArrangement(songWith());
        expect(roundByHand()).toBeNull();
        beat([[0, 36], [600, 38]]);
        expect(roundByHand()).toBeNull();
        now += 9000;
        beat(four);
        const [id] = roundByHand()!.phrases;
        useInk.getState().turned(id!, { looped: true });
        expect(roundByHand()).toBeNull();
    });
});

describe('L while the song plays', () => {
    it('loops the bars that were played, late too, and the song goes back by whole rounds', () => {
        store().setArrangement(songWith());
        store().play(0);
        rollTo(0, BAR);
        strike(60);
        rollTo(BAR + 100 * PER_MS, BAR + 2880);
        strike(64);
        rollTo(BAR + 2880 + 100 * PER_MS, 2 * BAR + 500);
        expect(loopFromSelection(now)).toBe(true);
        expect(loop()).toEqual([BAR, 2 * BAR, true]);
        expect(notes().map(([pitch]) => pitch)).toEqual([60, 64]);
        expect(driver.comeRound).toHaveBeenCalledWith(false);
        expect(driver.seek, 'no jump: the beat goes on').not.toHaveBeenCalled();
    });

    it('has what began in the round meanwhile heard at once, when the hand is only a little late', () => {
        store().setArrangement(songWith());
        store().play(0);
        strike(60);
        rollTo(100 * PER_MS, BAR + 100);
        loopFromSelection(now);
        expect(loop()).toEqual([0, BAR, true]);
        expect(driver.comeRound).toHaveBeenCalledWith(true);
    });

    it('does not double the first beat of the next round, struck by hand already', () => {
        store().setArrangement(songWith());
        store().play(0);
        strike(60);
        rollTo(100 * PER_MS, BAR - 40);
        strike(60, 5);
        loopFromSelection(now);
        expect(driver.comeRound, 'only behind the end of the round').not.toHaveBeenCalled();
        vi.runOnlyPendingTimers();
        expect(loop()).toEqual([0, BAR, true]);
        expect(notes()).toHaveLength(1);
        expect(driver.comeRound).toHaveBeenCalledWith(false);
    });

    it('is one step back', () => {
        store().setArrangement(songWith());
        store().play(0);
        strike(60);
        rollTo(100 * PER_MS, BAR);
        loopFromSelection(now);
        expect(useHistoryStore.getState().entries).toHaveLength(1);
        useHistoryStore.getState().undo();
        expect(notes()).toEqual([]);
        expect(loop()).toBeUndefined();
    });

    it('is about what was chosen, when that came after the notes', () => {
        store().setArrangement(songWith([bar('a', 4 * BAR)]));
        store().play(0);
        strike(60);
        rollTo(100 * PER_MS, BAR);
        useEditingContextStore.getState().setSelection('arrangement', { clipIds: ['a'] });
        loopFromSelection(now);
        expect(loop()).toEqual([4 * BAR, 5 * BAR, true]);
        expect(notes()).toEqual([]);
    });

    it('said once more turns the loop off', () => {
        store().setArrangement(songWith());
        store().play(0);
        strike(60);
        rollTo(100 * PER_MS, BAR);
        loopFromSelection(now);
        now += 500;
        loopFromSelection(now);
        expect(loop()).toEqual([0, BAR, false]);
    });

    it('with the canvas alone puts the last round of what was played over a loop into it, and turns it off when there is none', () => {
        store().setArrangement(songWith());
        store().play(0);
        strike(60);
        rollTo(100 * PER_MS, BAR);
        loopFromSelection(now);
        useUiViewStore.setState({ dockOpen: false });
        const round = (...strokes: [tick: number, key: number, keys?: string][]) => {
            let from = 0;
            for (const [tick, key, keys] of strokes) {
                rollTo(from, tick);
                strike(key, 100, keys);
                from = tick + 100 * PER_MS;
            }
            rollTo(from, BAR);
        };
        round([960, 72]);
        round([1920, 64], [2880, 36, 'pads']);
        // The hand is a little late: the next round has begun, with a stroke of its own.
        rollTo(0, 240);
        strike(65);
        expect(notes(), 'nothing goes in by itself').toEqual([[60, 0]]);
        expect(loopFromSelection(now)).toBe(true);
        expect(loop()).toEqual([0, BAR, true]);
        expect(notes().map(([pitch]) => pitch).sort()).toEqual([36, 60, 64, 65]);
        expect(store().arrangement!.tracks.map(({ clips }) => clips.length), 'one clip, not one for each round').toEqual([1, 1]);
        expect(useHistoryStore.getState().entries).toHaveLength(2);
        loopFromSelection(now += 500);
        expect(loop()).toEqual([0, BAR, false]);
    });
});

describe('L over a loop of two bars, with the canvas alone', () => {
    it('has the whole round in one clip though the hand began in the middle and was a little late', () => {
        store().setArrangement(songWith());
        store().apply([{ kind: 'setLoopRange', location: { id: 'loop', name: 'Loop', kind: 'loop', startTick: 0, endTick: 2 * BAR } }]);
        store().setLoopEnabled(true);
        useUiViewStore.setState({ dockOpen: false });
        store().play(0);
        const zero = now;
        for (let i = 0; i < 8; i++) {
            now = zero + (4 + i) * (960 / PER_MS);
            at(((4 + i) % 8) * 960);
            strike(60 + i);
        }
        now = zero + 12 * (960 / PER_MS) + 100;
        at(BAR + 100 * PER_MS);
        loopFromSelection(now);
        expect(store().arrangement!.tracks[0]!.clips.map(({ startTick, lengthTick }) => [startTick, lengthTick])).toEqual([[0, 2 * BAR]]);
        const kept = notes().sort(([a], [b]) => a! - b!);
        expect(kept.map(([pitch]) => pitch)).toEqual([60, 61, 62, 63, 64, 65, 66, 67]);
        kept.forEach(([, tick], i) => { expect(Math.abs(tick! - ((i + 4) % 8) * 960)).toBeLessThan(5); });
        useHistoryStore.getState().undo();
        expect(notes()).toEqual([]);
        loopFromSelection(now);
        expect(notes(), 'what was undone does not come back').toEqual([]);
    });

    it('said in words is about the round that was over by then', () => {
        store().setArrangement(songWith());
        store().apply([{ kind: 'setLoopRange', location: { id: 'loop', name: 'Loop', kind: 'loop', startTick: 0, endTick: 2 * BAR } }]);
        store().setLoopEnabled(true);
        useUiViewStore.setState({ dockOpen: false });
        store().play(0);
        const zero = now;
        const strikeAt = (beatAt: number, key: number) => {
            now = zero + beatAt * (960 / PER_MS);
            at((beatAt % 8) * 960);
            strike(key);
        };
        for (let i = 0; i < 8; i++) strikeAt(i, 60 + i);
        const said = zero + 8 * (960 / PER_MS) - 100;
        // The words took five beats to be understood, and the hands went on.
        now = zero + 13 * (960 / PER_MS);
        at(5 * 960);
        expect(loopFromSelection(now, said)).toBe(true);
        expect(notes().map(([pitch]) => pitch).sort()).toEqual([60, 61, 62, 63, 64, 65, 66, 67]);
        expect(loop()).toEqual([0, 2 * BAR, true]);
    });
});

describe('L after the first beat of all', () => {
    it('makes it two bars at the tempo it was played, and it goes on', () => {
        const zero = beat([[0, 36], [500, 38], [1300, 36], [2000, 38], [2667, 36], [3300, 38], [4600, 38]]);
        now = zero + 5333;
        expect(loopFromSelection(now)).toBe(true);
        expect(store().arrangement?.tempoBpm).toBe(90);
        expect(loop()).toEqual([0, 2 * BAR, true]);
        const kept = notes();
        expect(kept).toHaveLength(7);
        expect(kept[0]).toEqual([36, 0]);
        expect(Math.abs(kept[4]![1]! - BAR), 'half way is the second bar').toBeLessThan(4);
        expect(driver.play).toHaveBeenCalledOnce();
        expect(vi.mocked(driver.play).mock.calls[0]!.slice(1)).toEqual([0, { since: now, late: true }]);
        expect(useHistoryStore.getState().entries, 'one step back').toHaveLength(1);
    });

    it('keeps a bend where it was played, at the tempo it has now', () => {
        const bend = { id: 'synth.bend', sourceNodeId: 'keys', sourcePortId: 'bend', targetNodeId: 'synth', targetPortId: 'bend', type: 'control' } as Connection;
        useGraphStore.setState(({ connections }) => ({ connections: new Map(connections).set(bend.id, bend) }));
        const zero = now;
        beat([[0, 36], [500, 38], [1300, 36], [2000, 38]]);
        said.get('noted')!('note keys bend 1');
        now += 200;
        said.get('noted')!('note keys bend 0');
        now = zero + 2667;
        beat([[0, 36], [633, 38], [1933, 38]]);
        now = zero + 5333;
        expect(loopFromSelection(now)).toBe(true);
        const kept = notes();
        const source = Object.values(store().arrangement!.sources!).find((one) => one.kind === 'midi' && one.bend);
        const top = (source as MidiSource).bend!.find(({ value }) => value === 1)!;
        // It was pushed as the fourth note ended, 20 ms after that began.
        expect(top.tick - kept[3]![1]!).toBeGreaterThan(0);
        expect(top.tick - kept[3]![1]!).toBeLessThan(40);
        expect((source as MidiSource).bend!.at(-1)!.value).toBe(0);
    });

    it('goes on behind the first beat when the hand struck that with the key', () => {
        const zero = beat([[0, 36], [500, 38], [1000, 36], [1500, 38], [2000, 36]]);
        now = zero + 2050;
        loopFromSelection(now);
        expect(store().arrangement?.tempoBpm).toBe(120);
        expect(loop()).toEqual([0, BAR, true]);
        expect(notes()).toHaveLength(4);
        expect(vi.mocked(driver.play).mock.calls[0]!.slice(1)).toEqual([0, { since: zero + 2000, late: false }]);
    });

    it('fills a bar with rounds of a beat that is shorter, and goes on in it', () => {
        const zero = beat([[0, 36], [500, 38]]);
        now = zero + 1000;
        loopFromSelection(now);
        expect(store().arrangement?.tempoBpm).toBe(120);
        expect(loop()).toEqual([0, BAR, true]);
        expect(notes()).toEqual([[36, 0], [38, BAR / 4], [36, BAR / 2], [38, 3 * BAR / 4]]);
        expect(vi.mocked(driver.play).mock.calls[0]!.slice(1), 'both rounds are the same').toEqual([0, { since: now, late: true }]);
    });

    it('takes what was played on two instruments', () => {
        const zero = beat([[0, 36, 'pads'], [30, 60], [1000, 38, 'pads']]);
        now = zero + 2000;
        loopFromSelection(now);
        expect(notes().map(([pitch]) => pitch).sort()).toEqual([36, 38, 60]);
        expect(notes().find(([pitch]) => pitch === 60)![1]).toBeCloseTo(30 * PER_MS, -1);
    });

    it('comes too late to be in the rhythm: the loop is laid down, and nothing starts by itself', () => {
        const zero = beat([[0, 36], [500, 38], [1000, 36], [1500, 38]]);
        now = zero + 9000;
        loopFromSelection(now);
        expect(store().arrangement?.tempoBpm).toBe(120);
        expect(loop()).toEqual([0, BAR, true]);
        expect(driver.play).not.toHaveBeenCalled();
    });

    it('keeps the tempo of a song that has something in it', () => {
        store().setArrangement(songWith([bar('a', 0)]));
        const zero = beat([[0, 60], [500, 62], [1000, 64], [1500, 65]]);
        now = zero + 2150;
        loopFromSelection(now);
        expect(store().arrangement?.tempoBpm).toBe(120);
        expect(loop()!.slice(1)).toEqual([loop()![0] as number + BAR, true]);
        expect(driver.play).toHaveBeenCalledOnce();
    });

    it.each([
        ['others', () => useCoreLink.setState({ can: true, on: true, others: 1 })],
        ['a drum machine', () => useCoreClock.setState({ machines: [{ port: 'TR-8S', leads: 'on', follows: 'off', waits: false }] })],
    ])('keeps the tempo it shares with %s, and is whole bars of it', (_, share) => {
        share();
        const zero = beat([[0, 36], [500, 38], [1300, 36], [2000, 38], [2667, 36], [3300, 38]]);
        now = zero + 4100;
        loopFromSelection(now);
        useCoreLink.setState({ on: false, others: 0 });
        useCoreClock.setState({ machines: [] });
        expect(store().arrangement?.tempoBpm).toBe(120);
        expect(loop()).toEqual([0, 2 * BAR, true]);
        expect(driver.play).toHaveBeenCalledOnce();
    });

    it('said in words comes at any time: the strokes give the tempo, and it plays from the one', () => {
        // 93 beats a minute, by hand.
        const zero = beat([[0, 36], [640, 38], [980, 36], [1285, 36], [1940, 38], [2590, 36], [3215, 38], [3560, 36], [3870, 36], [4505, 38]]);
        now = zero + 9000;
        loopFromSelection(now, now);
        expect(Math.abs(store().arrangement!.tempoBpm - 93)).toBeLessThanOrEqual(1);
        expect(loop()).toEqual([0, 2 * BAR, true]);
        expect(notes()).toHaveLength(10);
        expect(vi.mocked(driver.play).mock.calls).toHaveLength(1);
        expect(vi.mocked(driver.play).mock.calls[0]!.slice(1), 'nobody struck the one with it').toEqual([0]);
        expect(useHistoryStore.getState().entries, 'one step back').toHaveLength(1);
    });

    it('is no beat when it is over in a moment', () => {
        const zero = beat([[0, 36]]);
        now = zero + 300;
        loopFromSelection(now);
        expect(notes()).toEqual([]);
        expect(driver.play).not.toHaveBeenCalled();
    });
});
