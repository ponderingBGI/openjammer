/**
 * What is played looks like the recording it is: a playhead goes along with
 * the hands, the first thing played sets the tempo, and Escape drops it.
 */

import { tempoAt } from '../tempoMap';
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
import { canDrop, dropPlayed, endTake, handsTick, stopHands, useHands } from '../hands';
import { keepLatest, useInk, type Phrase } from '../ink';
import { onTheBeat, setInTime } from '../inTime';
import { playSong } from '../playInk';
import { recordNow } from '../recordNow';
import { setTempoFollows } from '../tempoFollow';
import { meanTempo } from '../tempoSet';
import { buildTempoMap, tickToSample, tickToSeconds } from '../tempoMap';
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

    it('they have not rested while one key is held, and the clock goes on', () => {
        useGraphStore.setState({ nodes: new Map([node('keys', 'keys.in'), node('synth', 'audio.poly'), node('pads', 'keys.in'), node('bass', 'audio.poly')]), connections: new Map([wire('keys', 'synth'), wire('pads', 'bass')]) });
        const phrase = (id: number, on: string, startedAt: number, down?: 'key') => ({ id, node: on, on, startTick: 0, along: false, startedAt, ticksPerMs: PER_MS, notes: [{ pitch: 60, vel: 1, tick: 0, durTick: 192, down }] }) as Phrase;
        store().setArrangement(songWith());
        const held = phrase(1, 'synth', now, 'key');
        useInk.setState({ phrases: [held] });
        pass(1000);
        useInk.setState({ phrases: [held, phrase(2, 'bass', now)] });
        pass(5000);
        expect(useHands.getState().playing).toBe(true);
        expect(handsTick()).toBeCloseTo(6000 * PER_MS, 0);
        useInk.setState({ phrases: [{ ...held, notes: [{ ...held.notes[0]!, durTick: 6000 * PER_MS, down: undefined }] }, phrase(2, 'bass', now - 5000)] });
        pass(3100);
        expect(useHands.getState().playing).toBe(false);
    });

    it('Stop ends it, with the clock back and the notes there for the next Play', () => {
        store().setArrangement(songWith());
        strike(60);
        said.get('noted')!('note keys on 62 0.8');
        pass(300);
        expect(stopHands()).toBe(true);
        expect(useHands.getState()).toEqual({ playing: false, clock: null });
        expect(handsTick()).toBeUndefined();
        pass(200);
        said.get('noted')!('note keys off 62');
        expect(wet().map(({ notes }) => notes.map(({ durTick }) => Math.round(durTick / PER_MS)))).toEqual([[100, 300]]);
        // It is stopped: the button is Play again, and what comes next is another take.
        expect(stopHands()).toBe(false);
        strike(64);
        expect(wet()).toHaveLength(2);
        expect(useHands.getState().playing).toBe(true);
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

    it('gives back what made room for it in a clip', () => {
        const note = (id: string, tick: number, durTick: number) => ({ id, tick, durTick, pitch: 60, vel: 0.8 });
        const before = [note('long', 0, 1920), note('under', 1000, 100)];
        store().setArrangement(songWith({
            tracks: [{ id: 'track-1', ref: 'synth', name: 'Synth', clips: [{ id: 'clip', sourceId: 'src', startTick: 0, lengthTick: BAR }] }],
            sources: { src: { id: 'src', kind: 'midi', name: 'Synth', notes: before.slice(0, 1), lengthTick: BAR } },
        }));
        const notes = () => { const source = store().arrangement!.sources!.src!; return source.kind === 'midi' ? source.notes.map(({ tick, durTick }) => [tick, durTick]) : []; };
        store().play(0);
        at(0);
        rollTo(0, 960);
        strike(60);
        rollTo(960 + 100 * PER_MS, BAR - 10);
        store().stop();
        useArrangementStore.setState({ isPlaying: false, transportPending: null });
        playSong();
        expect(notes().length).toBe(2);
        expect(notes()[0]![1]).toBeLessThan(1920);
        expect(dropPlayed()).toBe(true);
        expect(notes()).toEqual([[0, 1920]]);
        useHistoryStore.getState().undo();
        expect(notes().length).toBe(2);
    });

    it('gives back the pitch strip of the clip it went into, unless that was changed since', () => {
        const bend = [{ tick: 0, value: 0 }, { tick: 3000, value: 0.5 }, { tick: 3840, value: 0 }];
        const played = () => {
            store().setArrangement(songWith({
                tracks: [{ id: 'track-1', ref: 'synth', name: 'Synth', clips: [{ id: 'clip', sourceId: 'src', startTick: 0, lengthTick: BAR }] }],
                sources: { src: { id: 'src', kind: 'midi', name: 'Synth', notes: [{ id: 'one', tick: 0, durTick: 100, pitch: 48, vel: 0.8 }], bend, lengthTick: BAR } },
            }));
            useInk.setState({ phrases: [{ id: 1, node: 'keys', on: 'synth', startTick: 960, along: true, startedAt: now, ticksPerMs: PER_MS, notes: [{ pitch: 60, vel: 1, tick: 0, durTick: 192 }], strips: { bend: [{ tick: 0, value: 0 }, { tick: 192, value: 1 }] } } as Phrase] });
            pass(200);
            playSong();
        };
        const line = () => { const source = store().arrangement!.sources!.src!; return source.kind === 'midi' ? source.bend : undefined; };
        played();
        expect(line()).not.toEqual(bend);
        expect(dropPlayed()).toBe(true);
        expect(line()).toEqual(bend);
        useHistoryStore.getState().undo();
        expect(line()).not.toEqual(bend);

        played();
        store().apply({ kind: 'setSourceStrip', sourceId: 'src', strip: 'bend', points: [{ tick: 0, value: 0.1 }] });
        expect(dropPlayed()).toBe(true);
        expect(line()![0], 'theirs, but for where its notes were').toEqual({ tick: 0, value: 0.1 });
    });

    it('waits for a drag to be over, and is one step then', async () => {
        store().setArrangement(songWith());
        strike(60);
        playSong();
        store().beginGesture('Move');
        expect(dropPlayed()).toBe(true);
        expect(pitches(), 'nothing half gone').toEqual([60]);
        store().abortGesture();
        await vi.advanceTimersByTimeAsync(100);
        expect(pitches()).toEqual([]);
        useHistoryStore.getState().undo();
        expect(pitches()).toEqual([60]);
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

    it('goes a quick run as one, with the time between its strokes', () => {
        expect(ticks(0, 40, 80, 960, 1920)).toEqual([0, 40, 80, 960, 1920]);
        expect(ticks(0, 500, 515, 530, 960), 'a chord').toEqual([0, 480, 495, 510, 960]);
        expect(ticks(0, 900, 960), 'a grace note').toEqual([0, 900, 960]);
    });

    it('leaves a held note as long as it was held', () => {
        setInTime(true);
        store().setArrangement(songWith());
        strike(60, 20);
        pass(63);
        said.get('noted')!('note keys on 64 0.8');
        pass(31);
        keepLatest();
        const source = Object.values(store().arrangement!.sources!).at(-1)!;
        const held = source.kind === 'midi' ? source.notes.find(({ pitch }) => pitch === 64)! : undefined;
        expect(held).toMatchObject({ tick: 240, durTick: Math.round(114 * PER_MS) - Math.round(83 * PER_MS) });
    });

    it('finds triplets', () => {
        expect(ticks(0, 320, 640)).toEqual([0, 320, 640]);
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

describe('a tempo that follows', () => {
    beforeEach(() => setTempoFollows(true));
    afterEach(() => setTempoFollows(false));

    /** Strokes on each half beat, from one tempo to the other; when each was, from the first on. */
    const slower = (from: number, to: number, count: number): number[] => {
        const when = [0];
        for (let i = 0; i < count; i++) {
            strike(60 + (i % 12));
            const gap = 30_000 / (from + ((to - from) * i) / count);
            if (i < count - 1) { pass(gap - 100); when.push(when[i]! + gap); }
        }
        return when;
    };
    const heardAt = () => {
        const { arrangement } = store();
        const map = buildTempoMap(arrangement!);
        const clip = clips().at(-1)!;
        const source = arrangement!.sources![clip.sourceId]!;
        const all = source.kind === 'midi' ? source.notes.map(({ tick }) => tickToSeconds(map, clip.startTick + tick) * 1000).sort((a, b) => a - b) : [];
        return all.map((ms) => ms - all[0]!);
    };

    it('comes into the song with what was played, which sounds as it did, and leaves with it', () => {
        store().setArrangement(songWith());
        const when = slower(120, 84, 32);
        pass(3100);
        expect(store().arrangement!.tempos).toBeUndefined();
        keepLatest();
        const { tempos } = store().arrangement!;
        expect(tempos!.length).toBeGreaterThan(2);
        expect(tempos![0]!.bpm).toBeGreaterThan(112);
        expect(tempos!.at(-1)!.bpm).toBeLessThan(92);
        heardAt().forEach((ms, i) => expect(Math.abs(ms - when[i]!)).toBeLessThan(3));
        useHistoryStore.getState().undo();
        expect(store().arrangement!.tempos).toBeUndefined();
        expect(clips()).toEqual([]);
        useHistoryStore.getState().redo();
        expect(store().arrangement!.tempos).toEqual(tempos);
    });

    it('leaves a tempo that is on its way to another one as it was, up to there', () => {
        store().setArrangement(songWith({ tempoBpm: 100 }));
        beat(600, 8);
        pass(3100);
        keepLatest();
        const [first] = clips();
        store().apply({ kind: 'setTempos', tempos: [{ tick: 0, bpm: 100, glide: true }, { tick: 96_000, bpm: 60 }] });
        const at = () => [0, first!.lengthTick / 2, first!.startTick + first!.lengthTick - 2].map((tick) => tempoAt(store().arrangement!, tick));
        const was = at();
        slower(130, 100, 32);
        pass(3100);
        keepLatest();
        expect(store().arrangement!.tempos!.at(-1)!.tick).toBeLessThan(96_000);
        at().forEach((bpm, i) => expect(bpm).toBeCloseTo(was[i]!, 2));
    });

    it('goes on behind what is there, which keeps its own', () => {
        store().setArrangement(songWith({ tempoBpm: 100 }));
        beat(600, 8);
        pass(3100);
        keepLatest();
        const [first] = clips();
        const before = store().arrangement!.tempos;
        expect(before).toBeUndefined();
        const when = slower(130, 100, 32);
        pass(3100);
        keepLatest();
        const { tempos } = store().arrangement!;
        expect(tempos![0]).toEqual({ tick: 0, bpm: 100 });
        const at = first!.startTick + first!.lengthTick;
        expect(tempos![1]!.tick).toBe(at);
        expect(tempos![1]!.bpm).toBeGreaterThan(120);
        heardAt().forEach((ms, i) => expect(Math.abs(ms - when[i]!)).toBeLessThan(3));
    });

    it('keeps how long a note was that is still held as it is kept', () => {
        store().setArrangement(songWith());
        slower(120, 84, 32);
        pass(257);
        said.get('noted')!('note keys on 72 0.8');
        pass(2000);
        endTake();
        const { arrangement } = store();
        const map = buildTempoMap(arrangement!);
        const clip = clips().at(-1)!;
        const source = arrangement!.sources![clip.sourceId]!;
        const last = source.kind === 'midi' ? source.notes.find(({ pitch }) => pitch === 72)! : undefined;
        const [from, to] = [last!.tick, last!.tick + last!.durTick].map((tick) => tickToSeconds(map, clip.startTick + tick) * 1000);
        expect(Math.abs(to! - from! - 2000)).toBeLessThan(15);
    });

    it('leaves with a take that is dropped once Play took it along', () => {
        store().setArrangement(songWith({ tempoBpm: 100 }));
        slower(130, 100, 32);
        pass(3100);
        playSong();
        const { tempos } = store().arrangement!;
        expect(tempos!.length).toBeGreaterThan(1);
        expect(dropPlayed()).toBe(true);
        expect(store().arrangement).toMatchObject({ tempoBpm: 100 });
        expect(store().arrangement!.tempos).toBeUndefined();
        useHistoryStore.getState().undo();
        expect(store().arrangement!.tempos).toEqual(tempos);
    });

    it('leaves the song its beat where something else goes on there', () => {
        store().setArrangement(songWith({ tempoBpm: 100, tracks: [...songWith().tracks, { id: 'track-2', ref: 'bass', name: 'Bass', clips: [{ id: 'long', sourceId: 'low', startTick: 0, lengthTick: 40 * BAR }] }], sources: { low: { id: 'low', kind: 'midi', name: 'Bass', notes: [], lengthTick: 40 * BAR } } }));
        slower(120, 84, 32);
        pass(3100);
        keepLatest();
        expect(store().arrangement!.tempos).toBeUndefined();
        expect(store().arrangement!.tempoBpm).toBe(100);
    });

    it('is off at first: one that slows down is one tempo', () => {
        setTempoFollows(false);
        store().setArrangement(songWith());
        slower(120, 84, 32);
        pass(3100);
        keepLatest();
        expect(store().arrangement!.tempos).toBeUndefined();
    });
});
