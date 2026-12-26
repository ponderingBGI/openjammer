/**
 * What is played looks like the recording it is: a playhead goes along with
 * the hands, the first thing played sets the tempo, and Escape drops it.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { attachCoreInk } from '../../core/coreInk';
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
import { canDrop, dropPlayed, endTake, handsTick, useHands } from '../hands';
import { keepLatest, useInk, type Phrase } from '../ink';
import { onTheBeat, setInTime } from '../inTime';
import { playSong } from '../playInk';
import { recordNow } from '../recordNow';
import { meanTempo } from '../tempoSet';
import { buildTempoMap, tickToSample } from '../tempoMap';
import type { Arrangement } from '../types';

/** 120 bpm at 960 ticks a beat: 1.92 ticks a millisecond, a bar in 2 s. */
const BAR = 3840;
const PER_MS = 1.92;

const node = (id: string, kind: string): [string, GraphNode] => [id, { id, type: 'core-kind', category: 'instruments', position: { x: 0, y: 0 }, data: { [CORE_KIND_KEY]: kind, name: id }, ports: [], parentId: null, childIds: [] } as unknown as GraphNode];
const wire = (from: string, to: string): [string, Connection] => [`${to}.notes`, { id: `${to}.notes`, sourceNodeId: from, sourcePortId: 'notes', targetNodeId: to, targetPortId: 'notes', type: 'control' }];
const said = new Map<string, (...words: string[]) => void>();
const session = {
    patch: docFromLines(['node keys keys.in', 'node synth audio.poly', 'wire keys.notes -> synth.notes']),
    on: (event: string, hear: (...words: string[]) => void) => { said.set(event, hear); return () => said.delete(event); },
} as unknown as CoreSession;

const songWith = (more: Partial<Arrangement> = {}): Arrangement => ({
    name: 'Song', tempoBpm: 120, ppq: 960, timeSignature: [4, 4], graph: { nodes: [], connections: [] },
    tracks: [{ id: 'track-1', ref: 'synth', name: 'Synth', clips: [] }], sources: {}, ...more,
});
const store = () => useArrangementStore.getState();
const clips = () => store().arrangement?.tracks.flatMap((track) => track.clips) ?? [];
const pitches = () => clips().flatMap((clip) => {
    const source = store().arrangement!.sources![clip.sourceId]!;
    return source.kind === 'midi' ? source.notes.map((note) => note.pitch) : [];
});
const wet = () => useInk.getState().phrases.filter((phrase) => !phrase.wiped && !phrase.kept);

let detach = () => {};
let now = 1_000_000;
const pass = (ms: number) => { now += ms; vi.advanceTimersByTime(ms); };
const strike = (key: number, ms = 100) => {
    said.get('noted')!(`note keys on ${key} 0.8`);
    pass(ms);
    said.get('noted')!(`note keys off ${key}`);
};
/** Strokes this many milliseconds apart. */
const beat = (gap: number, count: number) => { for (let i = 0; i < count; i++) { strike(60 + i); if (i < count - 1) pass(gap - 100); } };
const at = (tick: number) => {
    const { arrangement, loopEnabled, receiveTransportFrame } = store();
    receiveTransportFrame({ tick, sample: tickToSample(buildTempoMap(arrangement!), tick), bar: 1, beat: 1, phase: 0, motion: 1, rec: false, loop_on: loopEnabled });
};
const rollTo = (from: number, to: number) => { for (let tick = from; tick < to; tick += 33 * PER_MS) { at(tick); pass(33); } at(to); };

beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    now += 100_000;
    vi.spyOn(performance, 'now').mockImplementation(() => now);
    setSongTransportDriver({ play: vi.fn(), pause: vi.fn(), seek: vi.fn(), loop: vi.fn(), comeRound: vi.fn(), lacks: () => '' } as SongTransportDriver);
    store().setArrangement(null);
    useArrangementStore.setState({ playheadTick: 0, playOriginTick: 0, transportPending: null, pendingSeekSample: null, isPlaying: false, isRecording: false, transportMotion: 0, loopEnabled: false, loopOn: false, armedTrackIds: [] });
    useEditingContextStore.getState().clearSelection('arrangement');
    useHistoryStore.getState().clear();
    useUiViewStore.setState({ dockOpen: true });
    useInk.setState({ phrases: [], looked: {} });
    useGraphStore.setState({ nodes: new Map([node('keys', 'keys.in'), node('synth', 'audio.poly')]), connections: new Map([wire('keys', 'synth')]) });
    setInTime(false);
    detach = attachCoreInk(session);
});
afterEach(() => { detach(); setInTime(false); setSongTransportDriver(null); vi.restoreAllMocks(); vi.useRealTimers(); });

describe('while the hands play and the song stands', () => {
    it('a clock runs along, until they have rested', () => {
        store().setArrangement(songWith());
        expect(handsTick()).toBeUndefined();
        strike(60);
        expect(useHands.getState().playing).toBe(true);
        const before = handsTick()!;
        now += 500;
        expect(handsTick()! - before).toBeCloseTo(500 * PER_MS, 0);
        pass(5000);
        expect(useHands.getState()).toEqual({ playing: false, clock: null });
        expect(store().playheadTick, 'the song itself did not move').toBe(0);
    });

    it('Record ends the take and keeps it', () => {
        store().setArrangement(songWith());
        strike(60);
        pass(200);
        endTake();
        expect(pitches()).toEqual([60]);
        expect(useHands.getState().playing).toBe(false);
    });

    it('a pad on Record does what the button does', () => {
        store().setArrangement(songWith());
        strike(60);
        pass(200);
        recordNow();
        expect(pitches()).toEqual([60]);
        expect(store().armedTrackIds).toEqual([]);
        expect(store().transportPending).toBeNull();
    });
});

describe('the tempo of a song that has none', () => {
    it('is that of the first thing played, and the notes stay as fast as they were', () => {
        store().setArrangement(songWith());
        beat(600, 8);
        pass(4000);
        expect(store().arrangement!.tempoBpm).toBeCloseTo(100, 0);
        const [phrase] = wet();
        expect(phrase!.notes[4]!.tick / phrase!.ticksPerMs).toBeCloseTo(2400, -1);
        expect(phrase!.notes[4]!.tick, 'on the fifth beat').toBeCloseTo(3840, -2);
    });

    it('leaves what another instrument played as fast as it was', () => {
        const other = { id: 7, node: 'other', on: 'other', startTick: 0, startedAt: now, ticksPerMs: PER_MS, notes: [{ pitch: 60, velocity: 1, tick: 960, durTick: 480 }] } as unknown as Phrase;
        store().setArrangement(songWith());
        useInk.setState({ phrases: [other] });
        beat(600, 8);
        pass(4000);
        expect(store().arrangement!.tempoBpm).toBeCloseTo(100, 0);
        const { notes: [note], ticksPerMs } = wet().find(({ on }) => on === 'other')!;
        expect(ticksPerMs).toBeCloseTo(1.6, 1);
        expect(note!.tick / ticksPerMs).toBeCloseTo(500, -1);
        expect(note!.durTick / ticksPerMs).toBeCloseTo(250, -1);
    });

    it('is the 120 it goes at where somebody asked for that', () => {
        store().setArrangement(songWith());
        meanTempo();
        beat(600, 8);
        pass(4000);
        expect(store().arrangement!.tempoBpm).toBe(120);
    });

    it('stays then', () => {
        store().setArrangement(songWith());
        beat(600, 8);
        pass(4000);
        const { tempoBpm } = store().arrangement!;
        beat(430, 8);
        pass(4000);
        expect(store().arrangement!.tempoBpm).toBe(tempoBpm);
    });

    it('is kept by L, whose loop is whole bars of it', () => {
        store().setArrangement(songWith());
        beat(600, 8);
        pass(4000);
        const { tempoBpm } = store().arrangement!;
        beat(500, 4);
        pass(700);
        expect(loopFromSelection(now)).toBe(true);
        expect(store().arrangement!.tempoBpm).toBe(tempoBpm);
        const { startTick, endTick } = store().arrangement!.locations!.find(({ kind }) => kind === 'loop')!;
        expect((endTick! - startTick) % BAR).toBe(0);
    });

    it('is left alone where somebody set it, and by a few notes', () => {
        store().setArrangement(songWith());
        beat(600, 2);
        pass(4000);
        expect(store().arrangement!.tempoBpm).toBe(120);
        store().setTempo(90);
        store().setTempo(120);
        beat(600, 8);
        pass(4000);
        expect(store().arrangement!.tempoBpm).toBe(120);
    });
});

describe('Escape', () => {
    it('drops what is drawn', () => {
        store().setArrangement(songWith());
        strike(60);
        expect(canDrop()).toBe(true);
        expect(dropPlayed()).toBe(true);
        expect(wet()).toEqual([]);
        expect(useHands.getState().playing).toBe(false);
        expect(dropPlayed(), 'and is free for the next thing').toBe(false);
        useHistoryStore.getState().undo();
        expect(wet(), 'undo has it back').toHaveLength(1);
        useHistoryStore.getState().redo();
        expect(wet()).toEqual([]);
    });

    it('leaves what a hand kept', () => {
        store().setArrangement(songWith());
        strike(60);
        keepLatest();
        expect(dropPlayed()).toBe(false);
        expect(pitches()).toEqual([60]);
    });

    it('drops what Play took along', async () => {
        store().setArrangement(songWith());
        strike(60);
        playSong();
        expect(pitches()).toEqual([60]);
        expect(dropPlayed()).toBe(true);
        expect(clips()).toEqual([]);
        useHistoryStore.getState().undo();
        expect(pitches()).toEqual([60]);
    });

    it('takes a round the loop kept out of the song, not the one before it, and one undo has it back', () => {
        store().setArrangement(songWith({ locations: [{ id: 'loop', name: 'Loop', kind: 'loop', startTick: 0, endTick: BAR }] }));
        useArrangementStore.setState({ loopEnabled: true, loopOn: true });
        store().play(0);
        at(0);
        strike(60);
        rollTo(100 * PER_MS, BAR - 10);
        rollTo(0, BAR - 10);
        expect(pitches()).toEqual([60]);
        rollTo(0, 400);
        strike(64);
        rollTo(400 + 100 * PER_MS, BAR - 10);
        at(0);
        pass(33);
        expect(pitches().sort()).toEqual([60, 64]);
        expect(dropPlayed()).toBe(true);
        expect(pitches()).toEqual([60]);
        useHistoryStore.getState().undo();
        expect(pitches().sort()).toEqual([60, 64]);
    });

    it('leaves what was played long ago', () => {
        store().setArrangement(songWith());
        strike(60);
        playSong();
        pass(30_000);
        expect(dropPlayed()).toBe(false);
        expect(pitches()).toEqual([60]);
    });
});

describe('onto the beat', () => {
    const notes = (...ticks: number[]) => ticks.map((tick) => ({ tick, durTick: 200, pitch: 60, vel: 0.8 }));
    const ticks = (...from: number[]) => onTheBeat(notes(...from) as never, 0, 960).map(({ tick }) => tick);

    it('goes what is a little off, and a stroke between two places stays', () => {
        expect(ticks(0, 260, 455, 740, 960)).toEqual([0, 240, 480, 720, 960]);
        expect(ticks(0, 480, 600, 960)).toEqual([0, 480, 600, 960]);
    });

    it('finds triplets', () => {
        expect(ticks(0, 330, 630, 965, 1270, 1610)).toEqual([0, 320, 640, 960, 1280, 1600]);
    });

    it('only happens where it is asked for', () => {
        store().setArrangement(songWith());
        store().setTempo(121);
        store().setTempo(120);
        const kept = () => { const source = Object.values(store().arrangement!.sources!).at(-1)!; return source.kind === 'midi' ? source.notes.map(({ tick }) => tick) : []; };
        const play = () => { strike(60); pass(420); strike(62); keepLatest(); };
        play();
        expect(kept()[1]).toBe(Math.round(520 * PER_MS));
        pass(5000);
        setInTime(true);
        play();
        expect(kept().at(-1)! % 240).toBe(0);
    });
});
