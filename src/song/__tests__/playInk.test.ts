/**
 * What is drawn in the timeline is heard: Play takes it into the song, and
 * each round of a loop is heard in the next.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { commandNamed } from '../../components/Ask/commands';
import { laneCommands, songCommands, trackCommands } from '../../components/Ask/songCommands';
import { attachCoreInk } from '../../core/coreInk';
import type { CoreSession } from '../../core/CoreSession';
import { CORE_KIND_KEY } from '../../core/nodeKeys';
import { docFromLines } from '../../core/protocol';
import type { Connection, GraphNode } from '../../engine/types';
import { setSongTransportDriver, useArrangementStore, type SongTransportDriver } from '../../store/arrangementStore';
import { buildPaletteCtx } from '../../store/actionContext';
import { _resetForTests, registerAll } from '../../store/commandRegistry';
import { useEditingContextStore } from '../../store/editingContextStore';
import { useGraphStore } from '../../store/graphStore';
import { useHistoryStore } from '../../store/historyStore';
import { useUiViewStore } from '../../store/uiViewStore';
import { keepPhrase, shownPhrase, useInk } from '../ink';
import { playSong, showsInk } from '../playInk';
import { Take } from '../soundInk';
import { buildTempoMap, tickToSample } from '../tempoMap';
import type { Arrangement, ArrangementClip } from '../types';

const inPage = vi.hoisted(() => vi.fn(() => false));
vi.mock('../../core/coreSwitch', async (actual) => ({ ...(await actual<typeof import('../../core/coreSwitch')>()), inWebCore: inPage }));

/** 120 bpm at 960 ticks a beat: 1.92 ticks a millisecond, a bar in 2 s. */
const BAR = 3840;
const PER_MS = 1.92;

const node = (id: string, kind: string): [string, GraphNode] => [id, { id, type: 'core-kind', category: 'instruments', position: { x: 0, y: 0 }, data: { [CORE_KIND_KEY]: kind, name: id }, ports: [], parentId: null, childIds: [] } as unknown as GraphNode];
const wire = (from: string, to: string): [string, Connection] => [`${to}.notes`, { id: `${to}.notes`, sourceNodeId: from, sourcePortId: 'notes', targetNodeId: to, targetPortId: 'notes', type: 'control' }];

const said = new Map<string, (...words: string[]) => void>();
const session = {
    patch: docFromLines(['node keys keys.in', 'node pads keys.in', 'node synth audio.poly', 'node drums audio.poly', 'wire keys.notes -> synth.notes', 'wire pads.notes -> drums.notes']),
    on: (event: string, hear: (...words: string[]) => void) => { said.set(event, hear); return () => said.delete(event); },
} as unknown as CoreSession;

const bar = (id: string, startTick: number): ArrangementClip => ({ id, sourceId: `src-${id}`, startTick, lengthTick: BAR });
const songWith = (clips: ArrangementClip[] = [], more: Partial<Arrangement> = {}): Arrangement => ({
    name: 'Song', tempoBpm: 120, ppq: 960, timeSignature: [4, 4], graph: { nodes: [], connections: [] },
    tracks: [{ id: 'track-1', ref: 'synth', name: 'Synth', clips }],
    sources: Object.fromEntries(clips.map(({ sourceId }) => [sourceId, { id: sourceId, kind: 'midi' as const, name: 'Riff', notes: [], lengthTick: BAR }])),
    ...more,
});
const loop = (startTick: number, endTick: number): Partial<Arrangement> => ({ locations: [{ id: 'loop', name: 'Loop', kind: 'loop', startTick, endTick }] });

const store = () => useArrangementStore.getState();
const clips = () => store().arrangement?.tracks.flatMap((track) => track.clips) ?? [];
/** Each note of the song, where it is heard: `[pitch, tick, durTick]`. */
const notes = () => clips().flatMap((clip) => {
    const source = store().arrangement!.sources![clip.sourceId]!;
    return source.kind === 'midi' ? source.notes.map((note) => [note.pitch, clip.startTick + note.tick, note.durTick]) : [];
});

let driver: SongTransportDriver;
let detach = () => {};
let now = 0;
const on = (key: number, keys = 'keys') => said.get('noted')!(`note ${keys} on ${key} 0.8`);
const off = (key: number, keys = 'keys') => said.get('noted')!(`note ${keys} off ${key}`);
const strike = (key: number, ms = 100, keys = 'keys') => { on(key, keys); now += ms; off(key, keys); };
/** The engine says where the song is. */
const at = (tick: number) => {
    const { arrangement, loopEnabled, receiveTransportFrame } = store();
    receiveTransportFrame({ tick, sample: tickToSample(buildTempoMap(arrangement!), tick), bar: 1, beat: 1, phase: 0, motion: 1, rec: false, loop_on: loopEnabled });
};
/** The song goes on from `from` to `to`, said thirty times a second, `turn` first where it comes round. */
const rollTo = (from: number, to: number) => {
    for (let tick = from; tick < to; tick += 33 * PER_MS) { at(tick); now += 33; }
};

beforeEach(() => {
    now = 10_000;
    vi.spyOn(performance, 'now').mockImplementation(() => now);
    driver = { play: vi.fn(), pause: vi.fn(), seek: vi.fn(), loop: vi.fn(), lacks: () => '' };
    setSongTransportDriver(driver);
    store().setArrangement(null);
    useArrangementStore.setState({ playheadTick: 0, playOriginTick: 0, transportPending: null, pendingSeekSample: null, isPlaying: false, isRecording: false, transportMotion: 0, loopEnabled: false, loopOn: false, armedTrackIds: [] });
    useHistoryStore.getState().clear();
    useUiViewStore.setState({ dockOpen: true, surface: 'canvas' });
    useGraphStore.setState({
        nodes: new Map([node('keys', 'keys.in'), node('pads', 'keys.in'), node('synth', 'audio.poly'), node('drums', 'audio.poly')]),
        connections: new Map([wire('keys', 'synth'), wire('pads', 'drums')]),
    });
    detach = attachCoreInk(session);
});
afterEach(() => {
    detach();
    store().setArrangement(null);
    setSongTransportDriver(null);
    vi.restoreAllMocks();
});

describe('Play', () => {
    it('takes what every lane shows into the song before the song is asked to play', () => {
        strike(60, 500);
        now += 200;
        strike(36, 100, 'pads');
        expect(showsInk()).toBe(true);
        vi.mocked(driver.play).mockImplementation((arrangement) => {
            expect(arrangement.tracks.map((track) => [track.ref, track.clips.length])).toEqual([['synth', 1], ['drums', 1]]);
        });
        playSong();
        expect(driver.play).toHaveBeenCalledExactlyOnceWith(expect.anything(), 0);
        expect(notes()).toEqual([[60, 0, 960], [36, 0, 192]]);
        expect(showsInk()).toBe(false);
    });

    it('is undone a phrase at a time, and what was undone is not drawn and does not come back with the next Play', async () => {
        store().setArrangement(songWith());
        strike(60);
        playSong();
        store().stop();
        useHistoryStore.getState().undo();
        await Promise.resolve();
        expect(clips()).toHaveLength(0);
        expect(shownPhrase(useInk.getState(), 'synth')).toBeNull();
        playSong();
        expect(clips()).toHaveLength(0);
        store().stop();
        // It is not lost: the next phrase has it as the one before.
        now += 5000;
        strike(64);
        useInk.getState().look('synth', -1);
        expect(shownPhrase(useInk.getState(), 'synth')!.notes[0]!.pitch).toBe(60);
    });

    it('leaves what a looper recorded to the looper, and a press still keeps it', async () => {
        store().setArrangement(songWith());
        const { press, release } = useInk.getState();
        press('keys', 60, 100, now, { tick: 0, rolling: false, looped: true, ticksPerMs: PER_MS }, 'synth');
        release('keys', 60, now += 200);
        expect(showsInk()).toBe(false);
        playSong();
        expect(clips()).toHaveLength(0);
        store().stop();
        const phrase = shownPhrase(useInk.getState(), 'synth')!;
        expect(phrase.looped).toBe(true);
        // What is played once the looper has stopped is a phrase of its own.
        now += 200;
        strike(64);
        expect(shownPhrase(useInk.getState(), 'synth')!.notes.map(({ pitch }) => pitch)).toEqual([64]);
        useInk.getState().look('synth', -1);
        await keepPhrase(phrase, 'track-1');
        expect(notes()).toEqual([[60, 0, 384]]);
    });

    it('leaves what it does not come to, and what nobody sees', () => {
        store().setArrangement(songWith());
        strike(60);
        store().seek(BAR * 2);
        at(BAR * 2);
        playSong();
        expect(clips()).toHaveLength(0);
        store().stop();
        store().seek(0);
        useUiViewStore.setState({ dockOpen: false });
        playSong();
        expect(clips()).toHaveLength(0);
        store().stop();
        useUiViewStore.setState({ dockOpen: true });
        playSong();
        expect(clips()).toHaveLength(1);
    });

    it('begins with what was played last where that had no room at the playhead, and Stop goes back to the playhead', () => {
        store().setArrangement(songWith([bar('a', 0), bar('b', BAR)]));
        strike(60);
        playSong();
        expect(driver.play).toHaveBeenLastCalledWith(expect.anything(), BAR * 2);
        expect(notes()).toEqual([[60, BAR * 2, 192]]);
        store().stop();
        expect(store().playheadTick).toBe(0);
        // It is in the song now, which is heard from the playhead on.
        useArrangementStore.setState({ transportPending: null, pendingSeekSample: null });
        playSong();
        expect(driver.play).toHaveBeenLastCalledWith(expect.anything(), 0);
    });

    it('hears what was played along when the song is played again', () => {
        store().setArrangement(songWith());
        playSong();
        rollTo(0, BAR);
        strike(62);
        store().stop();
        expect(clips()).toHaveLength(0);
        useArrangementStore.setState({ transportPending: null, pendingSeekSample: null });
        playSong();
        expect(notes()).toHaveLength(1);
        expect(notes()[0]![1]).toBeGreaterThan(BAR * 0.9);
    });

    it('waits for a sound that is heard at once, and not for ever', async () => {
        vi.useFakeTimers({ toFake: ['setTimeout'] });
        try {
            store().setArrangement(songWith());
            const take = new Take(48000, 1, 0, 0);
            take.add(new Float32Array(48000));
            take.over = true;
            useInk.getState().sound('synth', take, now, { tick: 0, rolling: false, ticksPerMs: PER_MS });
            playSong();
            expect(driver.play).not.toHaveBeenCalled();
            await vi.advanceTimersByTimeAsync(1000);
            expect(driver.play).toHaveBeenCalledOnce();
        } finally {
            vi.useRealTimers();
        }
    });
});

describe('a key struck right after Play', () => {
    beforeEach(() => store().setArrangement(songWith()));
    const kept = () => {
        store().stop();
        at(0);
        now += 5000;
        store().seek(0);
        playSong();
        return notes();
    };

    it('before the engine has begun is the first beat, as long as it was held, and goes on into what follows', () => {
        playSong();
        now += 40;
        on(60);
        now += 80;
        // It began while the key was down.
        at(0);
        now += 120;
        off(60);
        at(120 * PER_MS);
        now += 280;
        at(400 * PER_MS);
        strike(64);
        expect(useInk.getState().phrases).toHaveLength(1);
        expect(kept()).toEqual([[60, 0, 384], [64, 768, 192]]);
    });

    it('is where the song was by then, when the engine says so late', () => {
        playSong();
        now += 200;
        on(60);
        now += 50;
        off(60);
        now += 50;
        // It says where it is after 300 ms, and has been playing for 250 of them.
        at(250 * PER_MS);
        now += 250;
        at(500 * PER_MS);
        strike(64, 50);
        expect(useInk.getState().phrases).toHaveLength(1);
        expect(kept()).toEqual([[60, 288, 96], [64, 960, 96]]);
    });

    it('from a place the playhead does not stand at, begins there', () => {
        store().setArrangement(songWith([bar('a', 0)]));
        store().seek(0);
        strike(62);
        now += 10;
        // No room at the playhead: Play begins behind the clip, where the phrase lies.
        playSong();
        const from = clips().at(-1)!.startTick;
        expect(from).toBeGreaterThan(0);
        now += 20;
        on(60);
        now += 30;
        at(from);
        expect(useInk.getState().phrases.at(-1)!.startTick).toBe(from);
    });
});

describe('a loop', () => {
    const begin = (from = 0, to = BAR) => {
        store().setArrangement(songWith([], loop(from, to)));
        useArrangementStore.setState({ loopEnabled: true });
        store().seek(from);
        playSong();
        at(from);
    };

    it('hears each round in the next, before that begins, and holds what is held to its end', () => {
        begin();
        rollTo(0, BAR / 2);
        strike(60);
        at(BAR / 2 + 192);
        on(64);
        rollTo(BAR / 2 + 192, BAR - 150 * PER_MS);
        // The round is not over yet.
        const made = notes();
        expect(made.map(([pitch]) => pitch)).toEqual([60, 64]);
        expect(made[1]![1]! + made[1]![2]!).toBeCloseTo(BAR, -1);
        off(64);
        rollTo(BAR - 150 * PER_MS, BAR);
        at(30);
        expect(notes()).toEqual(made);
        expect(useHistoryStore.getState().entries.length).toBe(1);
        // The next layer joins the same clip.
        rollTo(30, BAR / 4);
        strike(67);
        rollTo(BAR / 4 + 192, BAR);
        at(20);
        expect(clips()).toHaveLength(1);
        expect(notes().map(([pitch]) => pitch).sort()).toEqual([60, 64, 67]);
    });

    it('takes what is struck a hair too early for the next round as its first beat', () => {
        begin(BAR, BAR * 2);
        rollTo(BAR, BAR * 2 - 30 * PER_MS);
        at(BAR * 2 - 30 * PER_MS);
        on(60);
        now += 10;
        on(64);
        now += 30;
        at(BAR + 10 * PER_MS);
        expect(clips()).toHaveLength(0);
        now += 200;
        off(60);
        off(64);
        rollTo(BAR + 210 * PER_MS, BAR * 2);
        expect(notes().map(([pitch, tick]) => [pitch, tick])).toEqual([[60, BAR], [64, BAR]]);
        expect(notes()[0]![2]).toBeGreaterThan(200);
    });

    it('does not cut what the hand began in the new round before the engine said that it is there', () => {
        begin();
        rollTo(0, BAR);
        const last = store().playheadTick;
        now += (BAR - last) / PER_MS - 33 + 20;
        on(60);
        expect(useInk.getState().phrases.at(-1)!.startTick).toBeLessThan(100);
        now += 10;
        at(30 * PER_MS);
        expect(clips()).toHaveLength(0);
    });

    it('stays as it is while the timeline is closed', () => {
        begin();
        useUiViewStore.setState({ dockOpen: false });
        strike(60);
        rollTo(0, BAR);
        at(10);
        expect(clips()).toHaveLength(0);
        expect(useInk.getState().phrases).toHaveLength(1);
    });

    it('hears what was sung from the moment that is over', async () => {
        begin();
        rollTo(0, BAR / 2);
        const take = new Take(48000, 1, 0, 0);
        take.add(new Float32Array(24000));
        useInk.getState().sound('synth', take, now, { tick: BAR / 4, rolling: true, ticksPerMs: PER_MS });
        rollTo(BAR / 2, BAR);
        expect(useInk.getState().phrases[0]!.keeping).toBeUndefined();
        take.over = true;
        useInk.getState().turned(useInk.getState().phrases[0]!.id);
        expect(useInk.getState().phrases[0]!.keeping).toBe(true);
        await vi.waitFor(() => expect(useInk.getState().phrases[0]!.keeping).toBe(false));
    });
});

describe('a take of a microphone in a page', () => {
    const sing = (tick: number, over = true) => {
        const take = new Take(48000, 1, 0, 0);
        take.add(new Float32Array(24000));
        take.over = over;
        useInk.getState().sound('synth', take, now, { tick, rolling: true, ticksPerMs: PER_MS });
        return useInk.getState().phrases.at(-1)!;
    };
    const kept = () => useInk.getState().phrases.map((phrase) => Boolean(phrase.keeping || phrase.kept));
    beforeEach(() => {
        inPage.mockReturnValue(true);
        store().setArrangement(songWith([], { locations: [{ id: 'p', name: 'Punch', kind: 'punch', startTick: BAR, endTick: 2 * BAR }] }));
        useArrangementStore.setState({ armedTrackIds: ['track-1'] });
    });
    afterEach(() => {
        inPage.mockReturnValue(false);
        useArrangementStore.setState({ isRecording: false, armedTrackIds: [], punchEnabled: false });
    });

    it('is kept as it ends, and what still sounds once that is over', () => {
        sing(0);
        now += 10;
        useArrangementStore.setState({ isRecording: true });
        sing(BAR);
        const long = sing(2 * BAR, false);
        expect(kept()).toEqual([false, false, false]);
        useArrangementStore.setState({ isRecording: false });
        // Sung before Record, it is no part of the take.
        expect(kept()).toEqual([false, true, false]);
        long.take!.over = true;
        useInk.getState().turned(long.id);
        expect(kept()).toEqual([false, true, true]);
    });

    it('is only what was sung inside the punch, and into a track that is armed', () => {
        useArrangementStore.setState({ isRecording: true, punchEnabled: true });
        sing(0);
        sing(BAR);
        sing(2 * BAR);
        useArrangementStore.setState({ isRecording: false });
        expect(kept()).toEqual([false, true, false]);
        useArrangementStore.setState({ isRecording: true, punchEnabled: false, armedTrackIds: ['other'] });
        sing(BAR);
        useArrangementStore.setState({ isRecording: false });
        expect(kept()).toEqual([false, true, false, false]);
    });
});

describe('what an open microphone heard', () => {
    const hear = (only: Promise<boolean>) => {
        const take = new Take(48000, 1, 0, 0);
        take.add(new Float32Array(48000));
        take.over = true;
        take.onlySong = vi.fn(() => only);
        useInk.getState().sound('synth', take, now, { tick: 0, rolling: false, ticksPerMs: PER_MS });
        return { id: useInk.getState().phrases.at(-1)!.id, asked: take.onlySong };
    };
    const phrase = (id: number) => useInk.getState().phrases.find((one) => one.id === id)!;
    const isKept = (id: number) => Boolean(phrase(id).keeping || phrase(id).kept);
    beforeEach(() => store().setArrangement(songWith()));

    it('does not go into the song with Play where it is only the song again', async () => {
        const { id, asked } = hear(Promise.resolve(true));
        playSong();
        await vi.waitFor(() => expect(driver.play).toHaveBeenCalledOnce());
        expect(asked).toHaveBeenCalledOnce();
        expect(isKept(id)).toBe(false);
    });
    it('goes into it where somebody sang, and once', async () => {
        const { id, asked } = hear(new Promise((told) => setTimeout(told, 20, false)));
        // With no engine there is no place for the sound, so it is counted as it goes there.
        let times = 0;
        const end = useInk.subscribe((ink, before) => { if (ink.phrases.some((one) => one.id === id && one.keeping) && !before.phrases.some((one) => one.id === id && one.keeping)) times++; });
        playSong();
        playSong();
        expect(times).toBe(0);
        await vi.waitFor(() => expect(times).toBe(1));
        end();
        expect(asked).toHaveBeenCalledOnce();
    });
    it('is kept by a press, whatever it is', () => {
        const { id, asked } = hear(Promise.resolve(true));
        void keepPhrase(phrase(id), 'track-1');
        expect(asked).not.toHaveBeenCalled();
        expect(isKept(id)).toBe(true);
    });
});

it('a jump back while the song plays hears what was played there', () => {
    store().setArrangement(songWith());
    playSong();
    rollTo(0, BAR);
    strike(60);
    rollTo(BAR, BAR * 2);
    expect(clips()).toHaveLength(0);
    store().seek(BAR / 2);
    expect(clips()).toHaveLength(1);
});

describe('what was just played is the song for what is done to it by name', () => {
    const say = (words: string) => {
        registerAll([...songCommands(), ...trackCommands(store().arrangement?.tracks ?? []), ...laneCommands()]);
        const action = commandNamed(words, buildPaletteCtx());
        action?.run(buildPaletteCtx());
        return action?.title;
    };
    beforeEach(() => useEditingContextStore.setState(useEditingContextStore.getInitialState(), true));
    afterEach(() => _resetForTests());

    it('is put on the grid, and in another key', () => {
        strike(60, 500);
        now += 60;
        strike(64, 500);
        expect(say('quantize')).toBe('Quantize');
        expect(notes().map(([pitch, tick]) => [pitch, tick! % 240])).toEqual([[60, 0], [64, 0]]);
        now += 5000;
        strike(36, 100, 'pads');
        expect(say('octave up')).toBe('Octave up');
        expect(notes()[0]![0]).toBe(72);
    });

    it('is played from the start', () => {
        strike(60);
        expect(say('from the top')).toBe('Play from the start');
    });

    it('has a lane that can be named, and is a track from then on', () => {
        store().setArrangement(songWith());
        strike(36, 100, 'pads');
        const { nodes } = useGraphStore.getState();
        useGraphStore.setState({ nodes: new Map(nodes).set('drums', { ...nodes.get('drums')!, name: 'Drums' }) });
        expect(say('turn up drums')).toBe('Turn up Drums');
        expect(store().arrangement!.tracks.map(({ ref, gainDb }) => [ref, gainDb ?? 0])).toEqual([['synth', 0], ['drums', 3]]);
    });

    it('has no lane that can be named where a looper takes it', () => {
        strike(36, 100, 'pads');
        const { nodes } = useGraphStore.getState();
        useGraphStore.setState({ nodes: new Map(nodes).set('drums', { ...nodes.get('drums')!, name: 'Drums' }) });
        useInk.getState().turned(useInk.getState().phrases.at(-1)!.id, { looped: true });
        expect(say('mute drums')).toBeUndefined();
    });

    it('is not there while the timeline is closed', () => {
        strike(60);
        useUiViewStore.setState({ dockOpen: false });
        for (const words of ['quantize', 'from the top', 'octave up', 'mute synth']) expect([words, say(words)]).toEqual([words, undefined]);
    });
});
