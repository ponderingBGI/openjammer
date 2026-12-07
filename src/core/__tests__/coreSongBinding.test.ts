/**
 * The arrangement following a core session, against a session held by hand:
 * what is answered, and when, is the test's to say. Detaching stops the work
 * still waiting, each local edit is counted until its own answer, a play
 * whose seek is answered after a pause does not play, and the arrangement
 * store takes in a song from the engine without losing its ids, its place
 * or a song that waited for a gesture.
 */

import { afterEach, describe, expect, it } from 'vitest';
import { setSongTransportDriver, useArrangementStore } from '../../store/arrangementStore';
import { useHistoryStore } from '../../store/historyStore';
import { normalizeArrangement } from '../../song/normalize';
import { buildTempoMap, tickToSample } from '../../song/tempoMap';
import type { Arrangement } from '../../song/types';
import type { CoreAnswer, CoreSession } from '../CoreSession';
import { attachCoreSong } from '../coreSong';
import { applyOp, docFromLines, emptyDoc, parseOp, type CoreDoc } from '../protocol';

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));
const OK: CoreAnswer = { ok: true, lines: [], reasons: [] };

/** A session whose answers come when the test gives them. */
class HeldSession {
    status = 'live';
    patch: CoreDoc = docFromLines(['node clock ctl.transport autoplay=0']);
    song: CoreDoc = emptyDoc();
    requests: Array<{ line: string; answer: (a: CoreAnswer) => void }> = [];
    transports: Array<{ words: string; answer: (a: CoreAnswer) => void }> = [];
    private songs: Array<(doc: CoreDoc | null) => void> = [];
    private listeners = new Map<string, Set<(...args: unknown[]) => void>>();

    on(event: string, listener: (...args: unknown[]) => void): () => void {
        const set = this.listeners.get(event) ?? new Set();
        set.add(listener);
        this.listeners.set(event, set);
        return () => set.delete(listener);
    }

    loadSong(): Promise<CoreDoc | null> {
        return new Promise((resolve) => this.songs.push(resolve));
    }

    /** Answer the oldest `song` read with `lines`. */
    giveSong(lines: string[]): void {
        this.song = docFromLines(lines);
        this.songs.shift()?.(this.song);
    }

    request(line: string): Promise<CoreAnswer> {
        return new Promise((answer) => this.requests.push({ line, answer }));
    }

    edit(): Promise<{ ok: boolean; undo: string[]; reasons: string[] }> {
        return Promise.resolve({ ok: true, undo: [], reasons: [] });
    }

    transport(words: string): Promise<CoreAnswer> {
        return new Promise((answer) => this.transports.push({ words, answer }));
    }

    /** The engine takes a patch op and tells everyone. */
    patchOp(line: string): void {
        const parsed = parseOp(line)!;
        applyOp(this.patch, parsed);
        for (const listener of this.listeners.get('op') ?? []) listener(parsed, line);
    }

    /** The engine takes a song op and tells everyone. */
    tell(op: string): void {
        const parsed = parseOp(op)!;
        applyOp(this.song, parsed);
        for (const listener of this.listeners.get('song') ?? []) listener(parsed, op);
    }
}

const SONG = [
    'node song song name="S" ppq=960',
    'node t track name="T" order=0',
    'node m midi name="M" len=3840',
    'node m.n0 note of="m" at=0 len=480 key=60 vel=100',
    'node c clip track="t" source="m" at=0 len=3840',
];

let detach: (() => void) | null = null;

function attach(session: HeldSession): void {
    detach = attachCoreSong(session as unknown as CoreSession);
}

afterEach(() => {
    detach?.();
    detach = null;
    setSongTransportDriver(null);
    useArrangementStore.getState().setArrangement(null);
    useHistoryStore.getState().clear();
});

describe('the arrangement following a core session', () => {
    it('takes in nothing a session it stopped following answers late', async () => {
        useArrangementStore.getState().setArrangement(null);
        const session = new HeldSession();
        attach(session);
        detach!();
        detach = null;
        const other: Arrangement = normalizeArrangement({ name: 'Other', tempoBpm: 100, ppq: 960, graph: { nodes: [], connections: [] }, tracks: [{ id: 'x', ref: 'x', clips: [] }] });
        useArrangementStore.getState().setArrangement(other);
        session.giveSong(SONG);
        await flush();
        expect(useArrangementStore.getState().arrangement?.name).toBe('Other');
    });

    it('counts its own edits until their answers, not another client\'s', async () => {
        const session = new HeldSession();
        attach(session);
        session.giveSong(SONG);
        await flush();
        const store = useArrangementStore.getState();
        expect(store.arrangement?.tracks[0]?.clips[0]?.startTick).toBe(0);
        store.apply({ kind: 'setTrackName', trackId: 't', name: 'One' });
        store.apply({ kind: 'moveClip', clipId: 'c', startTick: 1920 });
        await flush();
        // The first edit is asked; another client's op is told; then ours.
        expect(session.requests.map((r) => r.line)).toEqual(['song set t.name "One"']);
        session.tell('node lead track name="Lead"');
        session.tell('set t.name "One"');
        await flush();
        // The second edit is not answered yet: the arrangement keeps it.
        expect(useArrangementStore.getState().arrangement?.tracks.find((t) => t.id === 't')?.clips[0]?.startTick).toBe(1920);
        session.requests[0]!.answer(OK);
        await flush();
        expect(session.requests[1]?.line).toBe('song set c.at 1920');
        expect(useArrangementStore.getState().arrangement?.tracks.find((t) => t.id === 't')?.clips[0]?.startTick).toBe(1920);
        session.tell('set c.at 1920');
        session.requests[1]!.answer(OK);
        await flush();
        // Both answered: the other client's track is taken in, with ours.
        const arr = useArrangementStore.getState().arrangement!;
        expect(arr.tracks.map((t) => t.id).sort()).toEqual(['lead', 't']);
        expect(arr.tracks.find((t) => t.id === 't')?.clips[0]?.startTick).toBe(1920);
    });

    it('rewires the instrument of a track whose name once read as another\'s id', async () => {
        // `bass_5f1` is what the page writes for `bass_1`; `bass_1` was written beside it, and is `bass_1~2` here.
        const session = new HeldSession();
        session.patch = docFromLines([
            'node clock ctl.transport autoplay=0',
            'node bass_5f1 timeline.track',
            'node bass_1 timeline.track',
            'node one audio.poly',
            'node two audio.poly',
            'node three audio.poly',
            'wire bass_5f1.notes -> one.notes',
            'wire bass_1.notes -> two.notes',
        ]);
        attach(session);
        session.giveSong(['node song song name="S" ppq=960', 'node bass_5f1 track name="Page" order=0', 'node bass_1 track name="Hand" order=1']);
        await flush();
        const store = useArrangementStore.getState();
        expect(store.arrangement?.tracks.map((t) => [t.id, t.ref])).toEqual([['bass_1', 'one'], ['bass_1~2', 'two']]);
        // The first track is deleted here; the second keeps its id.
        store.apply({ kind: 'removeTrack', trackId: 'bass_1' });
        await flush();
        expect(session.requests.map((r) => r.line)).toEqual(['song del bass_5f1']);
        session.tell('del bass_5f1');
        session.requests[0]!.answer(OK);
        await flush();
        expect(useArrangementStore.getState().arrangement?.tracks.map((t) => t.id)).toEqual(['bass_1~2']);
        // Its instrument changed on the canvas reaches it.
        session.patchOp('unwire two.notes');
        session.patchOp('wire bass_1.notes -> three.notes');
        await flush();
        expect(useArrangementStore.getState().arrangement?.tracks.map((t) => [t.id, t.ref])).toEqual([['bass_1~2', 'three']]);
    });

    it('does not play when paused before the seek of a play is answered', async () => {
        const session = new HeldSession();
        attach(session);
        session.giveSong(SONG);
        await flush();
        useArrangementStore.getState().play();
        useArrangementStore.getState().stop();
        expect(session.transports.map((t) => t.words)).toEqual(['seek 0', 'pause']);
        session.transports[0]!.answer(OK);
        await flush();
        expect(session.transports.map((t) => t.words)).toEqual(['seek 0', 'pause']);
    });
});

describe('the arrangement store taking in a song from the engine', () => {
    const base = (tempoBpm: number, extra: Partial<Arrangement> = {}): Arrangement => ({
        name: 'S',
        tempoBpm,
        ppq: 960,
        timeSignature: [4, 4],
        graph: { nodes: [], connections: [] },
        sources: { m: { id: 'm', kind: 'midi', name: 'M', lengthTick: 15360, notes: [{ id: 'note-1', tick: 0, durTick: 480, pitch: 60 }] } },
        tracks: [{ id: 't', ref: 't', clips: [{ id: 'c', sourceId: 'm', startTick: 0, lengthTick: 15360 }] }],
        ...extra,
    });

    it('mints no id another client already took', () => {
        const store = useArrangementStore.getState();
        store.setArrangement(base(120));
        const taken = base(120);
        const source = taken.sources!.m as Extract<NonNullable<Arrangement['sources']>[string], { kind: 'midi' }>;
        source.notes.push({ id: 'note-50', tick: 960, durTick: 480, pitch: 62 });
        // A song from the engine has no counter of its own.
        delete taken.idCounter;
        expect(useArrangementStore.getState().adoptArrangement(taken)).toBe(true);
        expect(useArrangementStore.getState().mintId('note')).toBe('note-51');
    });

    it('keeps the playhead\'s beat when the tempo changes under it', () => {
        setSongTransportDriver({ play: () => {}, pause: () => {}, seek: () => {}, loop: () => {}, lacks: () => '' });
        const slow = base(120);
        useArrangementStore.getState().setArrangement(slow);
        useArrangementStore.setState({
            isPlaying: true,
            transportMotion: 1,
            transportPending: null,
            playheadTick: 7680,
            transportSample: tickToSample(buildTempoMap(normalizeArrangement(slow)), 7680),
            transportFrameAtMs: globalThis.performance?.now() ?? Date.now(),
        });
        expect(useArrangementStore.getState().adoptArrangement(base(240))).toBe(true);
        expect(Math.abs(useArrangementStore.getState().currentTick() - 7680)).toBeLessThan(200);
        useArrangementStore.setState({ isPlaying: false });
    });

    it('lets whoever waited for a gesture hear it close when it is aborted', () => {
        const store = useArrangementStore.getState();
        store.setArrangement(base(120));
        store.beginGesture('Move');
        store.previewGesture({ kind: 'moveClip', clipId: 'c', startTick: 960 });
        const open: boolean[] = [];
        const off = useArrangementStore.subscribe((state) => open.push(state.isGestureOpen()));
        useArrangementStore.getState().abortGesture();
        off();
        expect(open.length).toBeGreaterThan(0);
        expect(open.at(-1)).toBe(false);
        expect(useArrangementStore.getState().arrangement?.tracks[0]?.clips[0]?.startTick).toBe(0);
    });
});
