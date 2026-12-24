/**
 * The arrangement following a core session, against a session held by hand:
 * what is answered, and when, is the test's to say. Detaching stops the work
 * still waiting, each local edit is counted until its own answer, a play
 * whose seek is answered after a stop does not play, and the arrangement
 * store takes in a song from the engine without losing its ids, its place
 * or a song that waited for a gesture.
 */

import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { setSongTransportDriver, useArrangementStore } from '../../store/arrangementStore';
import { useHistoryStore } from '../../store/historyStore';
import { normalizeArrangement } from '../../song/normalize';
import { buildTempoMap, tickToSample } from '../../song/tempoMap';
import { followShow, pullOut } from '../../song/show';
import type { Arrangement, MidiSource } from '../../song/types';
import { trackParamsRevision } from '../../song/automation';
import type { Verb } from '../../song/verbs';
import { CoreSession, type CoreAnswer } from '../CoreSession';
import { backstage } from '../backstage';
import { toggleCoreTransport } from '../coreTransport';
import { attachCoreSong, songFromArrangement } from '../coreSong';
import { EditLog, songEditsSent } from '../coreSongQueue';
import { EDIT_LINES_AHEAD, SONG_OPS_MOST, applyOp, docFromLines, emptyDoc, parseOp, songOpsRequest, splitOps, type CoreDoc, type Kind } from '../protocol';
import shipped from './fixtures/kinds';

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));
const OK: CoreAnswer = { ok: true, lines: [], reasons: [] };

/** A session whose answers come when the test gives them. */
class HeldSession {
    status = 'live';
    kinds = new Map((shipped as Kind[]).map((kind) => [kind.id, kind]));
    patch: CoreDoc = docFromLines(['node clock ctl.transport autoplay=0']);
    layout: CoreDoc = emptyDoc();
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

    /** How many times the page asked whether the engine records: answered at once, as nothing records. */
    recordAsked = 0;

    /** What waits for its beat, said as the engine does whenever a page asks. */
    waits: string[] = [];

    cue(words = ''): Promise<CoreAnswer> {
        if (words) return this.request(`cue ${words}`);
        for (const line of ['off', ...this.waits]) this.emit('cue', line);
        return Promise.resolve(OK);
    }

    request(line: string): Promise<CoreAnswer> {
        if (line === 'record') {
            this.recordAsked += 1;
            return Promise.resolve(OK);
        }
        return new Promise((answer) => this.requests.push({ line, answer }));
    }

    /** Song ops, asked as the one request the session makes of them, and answered as the test says. */
    async songOps(ops: readonly string[]): Promise<{ ok: boolean; undo: string[]; reasons: string[] }> {
        const answer = await this.request(songOpsRequest(ops));
        return { ok: answer.ok, undo: answer.lines.filter((l) => l.head === 'undo').map((l) => `song ${l.rest}`), reasons: answer.reasons };
    }

    songAtOnce = CoreSession.prototype.songAtOnce;
    hold(): () => Promise<string[]> {
        void this.transport('hold');
        return async () => {
            void this.transport('go');
            return [];
        };
    }

    /** Patch edits asked, each as its ops, and how. */
    edits: string[][] = [];
    editOptions: Array<{ together?: boolean; ahead?: number } | undefined> = [];

    protected turn: Promise<void> | null = null;
    inTurn = CoreSession.prototype.inTurn;

    /** The engine takes each op of the edit, and tells everyone, before it answers. */
    async edit(lines: string[], _taken?: unknown, options?: { together?: boolean; ahead?: number }): Promise<{ ok: boolean; undo: string[]; reasons: string[] }> {
        this.edits.push([...lines]);
        this.editOptions.push(options);
        await Promise.resolve();
        for (const line of lines) this.patchOp(line);
        return { ok: true, undo: [], reasons: [] };
    }

    transport(words: string): Promise<CoreAnswer> {
        return new Promise((answer) => this.transports.push({ words, answer }));
    }

    /** The engine takes a patch op and tells everyone. Where a card stands goes to the layout. */
    patchOp(line: string): void {
        if (line.startsWith('layout ')) {
            applyOp(this.layout, parseOp(line.slice('layout '.length))!);
            return;
        }
        const parsed = parseOp(line)!;
        applyOp(this.patch, parsed);
        for (const listener of this.listeners.get('op') ?? []) listener(parsed, line);
    }

    /** The engine tells everyone `event`. */
    emit(event: string, ...args: unknown[]): void {
        for (const listener of this.listeners.get(event) ?? []) listener(...args);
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

    it('lets a song that plays on after the engine was away play on, and stops where it began', async () => {
        const session = new HeldSession();
        attach(session);
        session.giveSong(SONG);
        await flush();
        const says = (motion: string, position: number) =>
            session.emit('transport', 'clock', `clock ${motion} position=${position} bar=1 beat=1 bpm=120 meter=4/4 loop=off count=0 map=none frame=0`);
        says('playing', 1);
        says('playing', 3);
        const { playOriginTick } = useArrangementStore.getState();
        session.emit('songReloaded');
        session.giveSong(SONG);
        await flush();
        says('playing', 5);
        expect(session.transports).toEqual([]);
        expect(useArrangementStore.getState()).toMatchObject({ isPlaying: true, playheadTick: 5 * 960, playOriginTick });
        // One that did not play on is shown standing where it is.
        session.emit('songReloaded');
        session.giveSong(SONG);
        await flush();
        says('paused', 6);
        expect(session.transports).toEqual([]);
        expect(useArrangementStore.getState()).toMatchObject({ isPlaying: false, playheadTick: 6 * 960 });
    });

    it('shows what waited before the page came, each in the song those before it make, and keeps its own until all are answered', async () => {
        const session = new HeldSession();
        session.waits = ['4 node more track; node riff midi len=960', '8 node new clip track="lead" source="riff" at=7680 len=960'];
        attach(session);
        session.giveSong([...SONG, 'node lead track name="Lead"']);
        await flush();
        const comesIn = () => useArrangementStore.getState().comesIn.map(({ atTick, tracks }) => [atTick, tracks]);
        await vi.waitFor(() => expect(comesIn()).toEqual([[7680, { lead: 'anew' }]]));

        const { later } = useArrangementStore.getState();
        const verbs = (mute: boolean): Verb[] => [{ kind: 'setTrackMute', trackId: 'lead', mute }];
        const [first, second] = [later(3840, verbs(true)), later(11520, [])];
        await vi.waitFor(() => expect(session.requests.at(-1)?.line).toMatch(/^cue 4 .*set lead\.mute 1/));
        session.waits = [session.requests.at(-1)!.line.replace(/^cue /, ''), session.waits[1]!];
        // Heard of in the middle of it, by the answer to another: its own stays shown.
        session.emit('cue', 'off');
        await new Promise((done) => setTimeout(done, 60));
        expect(comesIn()[0]).toEqual([3840, { lead: false }]);
        session.requests.pop()!.answer(OK);
        expect(await first).toEqual([]);
        // The engine went away over the second one: that is no yes.
        await vi.waitFor(() => expect(session.requests.at(-1)?.line).toMatch(/^cue 12/));
        session.requests.pop()!.answer({ ok: false, lines: [], reasons: [], gone: true });
        expect(await second).toEqual(['the engine went away before it answered']);
        await vi.waitFor(() => expect(comesIn()).toEqual([[3840, { lead: false }], [7680, { lead: 'anew' }]]));
    });

    describe('the loop switch', () => {
        const LOOPED = [...SONG, 'node l location name="Loop" type="loop" at=0 end=3840'];
        const says = (session: HeldSession, loop: string, position = 0) =>
            session.emit('transport', 'clock', `clock playing position=${position} bar=1 beat=1 bpm=120 meter=4/4 loop=${loop} count=0 map=none frame=0`);
        const on = () => useArrangementStore.getState().loopEnabled;

        it('is as the engine has it when the song is read, also again after the engine was away', async () => {
            const session = new HeldSession();
            attach(session);
            session.giveSong(LOOPED);
            await flush();
            says(session, '0-4');
            expect(on()).toBe(true);
            session.emit('songReloaded');
            session.giveSong(LOOPED);
            await flush();
            expect(on()).toBe(true);
            expect(session.transports).toEqual([]);
        });

        it('follows who else turns it, and is not turned back by what the engine said before it heard this page', async () => {
            const session = new HeldSession();
            attach(session);
            session.giveSong(LOOPED);
            await flush();
            says(session, 'off');
            says(session, '0-4', 1);
            expect(on()).toBe(true);
            says(session, 'off', 2);
            expect(on()).toBe(false);

            useArrangementStore.getState().setLoopEnabled(true);
            says(session, 'off', 3);
            expect(on()).toBe(true);
            session.transports[0]!.answer(OK);
            await flush();
            says(session, 'off', 3.5);
            expect(on()).toBe(true);
            says(session, '0-4', 4);
            expect(on()).toBe(true);
            expect(session.transports.map((t) => t.words)).toEqual(['loop 0 4']);
        });

        it('is longer once a show is pulled out of it, and what plays goes along with it, there and back', async () => {
            const session = new HeldSession();
            session.patch = docFromLines(['node clock ctl.transport autoplay=0', 'node t timeline.track']);
            attach(session);
            const unfollow = followShow();
            onTestFinished(unfollow);
            session.giveSong(LOOPED);
            await flush();
            const store = () => useArrangementStore.getState();
            const goesRound = () => { for (let beat = 0; beat < 4; beat += 0.25) says(session, '0-4', beat); };
            const ends = async () => {
                await flush();
                while (session.requests.length) {
                    for (const { line, answer } of session.requests.splice(0)) {
                        for (const op of line.startsWith('song ops ') ? splitOps(line.slice('song ops '.length)) : [line.slice('song '.length)]) session.tell(op);
                        answer(OK);
                    }
                    await flush();
                }
                return session.transports.splice(0).map((t) => t.words);
            };
            goesRound();
            store().apply({ kind: 'setTrackMute', trackId: 't', mute: true });
            goesRound();
            goesRound();
            says(session, '0-4', 1);
            await ends();
            store().apply([{ kind: 'compound', verbs: pullOut(store().arrangement!) }]);
            expect(await ends()).toEqual(['hold', 'loop 0 12', 'along 8', 'go']);
            says(session, '0-12', 9);
            useHistoryStore.getState().undo();
            expect(await ends()).toEqual(['hold', 'loop 0 4', 'along into 0 4', 'go']);
            // Its end pulled by hand to the same place is no show: the playhead stays.
            const loop = store().arrangement!.locations![0]!;
            store().apply({ kind: 'setLoopRange', location: { ...loop, endTick: 3 * 3840 } });
            expect(await ends()).toEqual(['loop 0 12']);
        });

        it('comes round into a loop that was closed behind it, once the engine has the loop', async () => {
            const session = new HeldSession();
            session.patch = docFromLines(['node clock ctl.transport autoplay=0', 'node t timeline.track']);
            attach(session);
            session.giveSong(SONG);
            await flush();
            const store = () => useArrangementStore.getState();
            store().apply({ kind: 'setLoopRange', location: { id: 'loop', name: 'Loop', kind: 'loop', startTick: 0, endTick: 7680 } });
            store().setLoopEnabled(true);
            store().comeRound(true);
            expect(session.transports, 'it stands still').toEqual([]);
            store().play(0);
            says(session, '0-8', 9);
            store().comeRound(true);
            const said: string[] = [];
            await flush();
            while (session.requests.length + session.transports.length) {
                for (const { line, answer } of session.requests.splice(0)) {
                    if (line.startsWith('song ')) session.tell(line.slice('song '.length));
                    answer(OK);
                }
                for (const { words, answer } of session.transports.splice(0)) { said.push(words); answer(OK); }
                await flush();
            }
            expect(said).toContain('loop 0 8');
            expect(said.at(-1)).toBe('seek into 0 8 late');
        });

        it('begins as far into the round as the hand is that began the beat', async () => {
            const session = new HeldSession();
            session.patch = docFromLines(['node clock ctl.transport autoplay=0', 'node t timeline.track']);
            attach(session);
            session.giveSong([...SONG, 'node l location name="Loop" type="loop" at=0 end=7680']);
            await flush();
            const store = () => useArrangementStore.getState();
            useArrangementStore.setState({ loopEnabled: true });
            const now = vi.spyOn(performance, 'now').mockReturnValue(5000);
            onTestFinished(() => now.mockRestore());
            // 100 ms at 120 are a fifth of a beat.
            store().play(0, { since: 4900, late: true });
            await flush();
            expect(session.transports.map((t) => t.words).filter((words) => !words.startsWith('loop'))).toEqual(['hold', 'seek 8.2', 'play', 'seek into 0 8 late', 'go']);
        });

        it('lets what plays go on in its place of the music when time comes in before it or goes', async () => {
            const session = new HeldSession();
            session.patch = docFromLines(['node clock ctl.transport autoplay=0', 'node t timeline.track']);
            attach(session);
            session.giveSong(SONG);
            await flush();
            const store = () => useArrangementStore.getState();
            const said = async () => {
                await flush();
                while (session.requests.length) {
                    for (const { line, answer } of session.requests.splice(0)) {
                        for (const op of line.startsWith('song ops ') ? splitOps(line.slice('song ops '.length)) : [line.slice('song '.length)]) session.tell(op);
                        answer(OK);
                    }
                    await flush();
                }
                return session.transports.splice(0).map((t) => t.words);
            };
            says(session, 'off', 3);
            await said();
            store().apply({ kind: 'insertTime', atTick: 960, durationTick: 3840, trackIds: ['t'], moveLocations: true });
            expect(await said()).toContain('along 4');
            says(session, 'off', 7);
            useHistoryStore.getState().undo();
            expect(await said()).toContain('along -4');
            // Behind it nothing that plays now is moved.
            says(session, 'off', 0.5);
            store().apply({ kind: 'insertTime', atTick: 960, durationTick: 3840, trackIds: ['t'], moveLocations: true });
            expect((await said()).filter((words) => words.startsWith('along'))).toEqual([]);
        });

        it('stays off when the song has no stretch to go round', async () => {
            const session = new HeldSession();
            attach(session);
            session.giveSong(SONG);
            await flush();
            says(session, '0-4');
            expect(on()).toBe(false);
        });
    });

    it('lets two exports waiting at once both hear an edit the engine refused on its way', async () => {
        const session = new HeldSession();
        attach(session);
        session.giveSong(SONG);
        await flush();
        useArrangementStore.getState().apply({ kind: 'setTrackName', trackId: 't', name: 'One' });
        await flush();
        expect(session.requests.map((r) => r.line)).toEqual(['song set t.name "One"']);
        // The dialog and the agent's tool wait on the same queued edit.
        const dialog = songEditsSent();
        const agent = songEditsSent();
        session.requests[0]!.answer({ ok: false, lines: [], reasons: ['there is no track t'] });
        expect(await dialog).toEqual(['The song refused an edit: there is no track t']);
        expect(await agent).toEqual(['The song refused an edit: there is no track t']);
        // A wait after it, with nothing on its way, hears none: the refusal is old news.
        expect(await songEditsSent()).toEqual([]);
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

    it('sends a change of thousands of ops as a few song ops requests, and says the op a refused one names', async () => {
        const session = new HeldSession();
        attach(session);
        session.giveSong(SONG);
        await flush();
        const arr = useArrangementStore.getState().arrangement!;
        const source = arr.sources!['m'] as MidiSource;
        // A source of six thousand notes more: an import, a paste of a long part.
        const notes = Array.from({ length: 6000 }, (_, i) => ({ id: `n${i}`, tick: i * 10, durTick: 5, pitch: 40 + (i % 40), vel: 90 }));
        useArrangementStore.getState().setArrangement({ ...arr, sources: { ...arr.sources, m: { ...source, notes: [...source.notes, ...notes] } } }, { history: 'record' });
        await flush();
        // Asked one request at a time, each all or none: the first is on its way.
        expect(session.requests).toHaveLength(1);
        const first = session.requests[0]!.line;
        expect(first.startsWith('song ops node ')).toBe(true);
        expect(splitOps(first.slice('song ops '.length))).toHaveLength(SONG_OPS_MOST);
        session.requests[0]!.answer(OK);
        await flush();
        const second = session.requests[1]!.line;
        expect(splitOps(second.slice('song ops '.length)).length).toBeGreaterThanOrEqual(6000 - SONG_OPS_MOST);
        const refusals = songEditsSent();
        session.requests[1]!.answer({ ok: false, lines: [], reasons: ["op 7 of 1904 ('node m.n4102 note'): no room"] });
        expect(await refusals).toEqual(["The song refused an edit: op 7 of 1904 ('node m.n4102 note'): no room"]);
        expect(session.requests).toHaveLength(2);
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
        // The ops of one change go as one request, all or none.
        expect(session.requests.map((r) => r.line)).toEqual(['song ops del bass_5f1; set bass_1.order 0']);
        session.tell('del bass_5f1');
        session.tell('set bass_1.order 0');
        session.requests[0]!.answer(OK);
        await flush();
        expect(useArrangementStore.getState().arrangement?.tracks.map((t) => t.id)).toEqual(['bass_1~2']);
        // Its instrument changed on the canvas reaches it.
        session.patchOp('unwire two.notes');
        session.patchOp('wire bass_1.notes -> three.notes');
        await flush();
        expect(useArrangementStore.getState().arrangement?.tracks.map((t) => [t.id, t.ref])).toEqual([['bass_1~2', 'three']]);
    });

    describe('what is written before the song is read', () => {
        const track = (id: string) => ({ id, ref: id, name: id, clips: [{ id: `${id}-c`, trackId: id, sourceId: `${id}-m`, startTick: 0, lengthTick: 3840 }] });
        const made = (id: string) => normalizeArrangement({ name: 'S', ppq: 960, tempoBpm: 120, tracks: [track(id)], sources: { [`${id}-m`]: { id: `${id}-m`, kind: 'midi', name: id, lengthTick: 3840, notes: [{ id: 'n0', tick: 0, durTick: 480, pitch: 60, velocity: 100 }] } } } as unknown as Arrangement);
        const tracks = () => useArrangementStore.getState().arrangement?.tracks.map((item) => item.id);

        it('stays, and is sent to an engine without a song', async () => {
            const session = new HeldSession();
            attach(session);
            useArrangementStore.getState().setArrangement(made('lead'), { history: 'record' });
            session.giveSong([]);
            await flush();
            expect(tracks()).toEqual(['lead']);
            expect(session.requests[0]!.line).toContain('node lead track');
            expect(useHistoryStore.getState().entries).toHaveLength(1);
        });

        it('stands after the tracks of the song that is read', async () => {
            const session = new HeldSession();
            attach(session);
            useArrangementStore.getState().setArrangement(made('lead'), { history: 'record' });
            session.giveSong(SONG);
            await flush();
            expect(tracks()).toEqual(['t', 'lead']);
            expect(session.requests[0]!.line).not.toContain('node t track');
        });

        it('gives way to a song that uses its names', async () => {
            const session = new HeldSession();
            attach(session);
            useArrangementStore.getState().setArrangement(made('t'), { history: 'record' });
            session.giveSong(SONG);
            await flush();
            expect(useArrangementStore.getState().arrangement?.tracks.map((item) => item.name)).toEqual(['T']);
            expect(session.requests).toEqual([]);
        });
    });

    it('keeps what can be undone when an engine without a song comes back, and forgets it when a document opens', async () => {
        const undoable = () => useHistoryStore.getState().entries.length;
        const did = (label: string) => useHistoryStore.getState().record([{ domain: 'core', verb: { lines: ['set out.gain 0.5'] } }], [{ domain: 'core', verb: { lines: ['unset out.gain'] } }], label, 'graph');
        const session = new HeldSession();
        did('Another document');
        attach(session);
        session.giveSong([]);
        await flush();
        expect(undoable()).toBe(0);
        did('Move the synth');
        session.emit('loaded');
        session.giveSong([]);
        await flush();
        expect(undoable()).toBe(1);
        // A song someone else began meanwhile comes in, and still nothing is forgotten.
        session.emit('loaded');
        session.giveSong(['node song song', 'node t track name="Bass"']);
        await flush();
        expect(useArrangementStore.getState().arrangement?.tracks).toHaveLength(1);
        expect(undoable()).toBe(1);
    });

    it('tells a transport that is still on its way of the loop once the engine runs it, and before it plays', async () => {
        const session = new HeldSession();
        session.patch = emptyDoc();
        let run = () => {};
        // The engine tells of the lines it took, and answers when it runs them.
        session.edit = async (lines) => {
            for (const line of lines) session.patchOp(line);
            await new Promise<void>((resolve) => { run = resolve; });
            return { ok: true, undo: [], reasons: [] };
        };
        attach(session);
        session.giveSong([...SONG, 'node l location type="loop" name="Loop" at=0 end=3840']);
        await flush();
        const store = useArrangementStore.getState();
        store.play(0);
        await flush();
        expect(backstage(session.patch).has('transport')).toBe(true);
        // It is here, and the engine would not know it by its name yet.
        store.setLoopEnabled(true);
        await flush();
        expect(session.transports).toEqual([]);
        run();
        await flush();
        expect(session.transports.map((t) => t.words)).toEqual(['loop 0 4', 'seek 0']);
        // Off and on again, with nothing on its way, it is told at once.
        store.setLoopEnabled(false);
        store.setLoopEnabled(true);
        expect(session.transports.slice(2).map((t) => t.words)).toEqual(['loop off', 'loop 0 4']);
    });

    it('takes back that the sound has not answered once it answers, and leaves the playhead where it was put', async () => {
        const session = new HeldSession();
        attach(session);
        session.giveSong(SONG);
        await flush();
        const store = useArrangementStore.getState();
        store.seek(1920);
        // What the store says of a sound card that takes nothing for a while (`armPendingTransportTimeout`).
        useArrangementStore.setState({ transportPending: null, pendingSeekSample: null, transportAwaitedCommand: 'seek', transportError: 'The sound has not answered yet.' });
        // Where it was before is no answer.
        session.emit('transport', 'clock', 'clock paused position=0 bar=1 beat=1 bpm=120 meter=4/4 loop=off count=0 map=none frame=0');
        expect(useArrangementStore.getState()).toMatchObject({ playheadTick: 1920, transportAwaitedCommand: 'seek' });
        session.emit('transport', 'clock', 'clock paused position=2 bar=1 beat=3 bpm=120 meter=4/4 loop=off count=0 map=none frame=0');
        const now = useArrangementStore.getState();
        expect(now.transportError).toBeNull();
        expect(now.transportAwaitedCommand).toBeNull();
        expect(now.playheadTick).toBe(1920);
    });

    it('goes where someone else moved the song right after its own seek, and plays from there', async () => {
        const session = new HeldSession();
        attach(session);
        session.giveSong(SONG);
        await flush();
        const store = useArrangementStore.getState();
        const said = (beat: number) => session.emit('transport', 'clock', `clock paused position=${beat} bar=1 beat=1 bpm=120 meter=4/4 loop=off count=0 map=none frame=0`);
        said(0);
        vi.useFakeTimers();
        try {
            store.seek(1920);
            session.transports.at(-1)!.answer({ ok: true, lines: [], reasons: [] });
            await vi.advanceTimersByTimeAsync(400);
            // It has said nothing since: the playhead stays where it was put.
            expect(useArrangementStore.getState()).toMatchObject({ playheadTick: 1920, transportPending: 'seek' });

            store.seek(960);
            session.transports.at(-1)!.answer({ ok: true, lines: [], reasons: [] });
            await vi.advanceTimersByTimeAsync(10);
            said(3);
            await vi.advanceTimersByTimeAsync(400);
            expect(useArrangementStore.getState()).toMatchObject({ playheadTick: 2880, transportPending: null, transportError: null });
        } finally {
            vi.useRealTimers();
        }
        store.play();
        await flush();
        expect(session.transports.at(-1)!.words).toBe('seek 3');
    });

    it('plays a song whose patch has no transport yet: it is made then, at its tempo, and is no card', async () => {
        const session = new HeldSession();
        session.patch = docFromLines(['node t audio.poly']);
        attach(session);
        session.giveSong(SONG);
        await flush();
        useArrangementStore.getState().play();
        await flush();
        expect(session.edits.flat()).toEqual(['node transport ctl.transport autoplay=0 bpm=120 per_bar=4 unit=4']);
        expect(session.transports.map((t) => t.words)).toEqual(['seek 0']);
        expect(useArrangementStore.getState().transportError).toBeNull();
        expect(backstage(session.patch).has('transport')).toBe(true);
    });

    it('asks a transport that was just made again until it runs, and only then to play', async () => {
        const session = new HeldSession();
        session.patch = docFromLines(['node t audio.poly']);
        attach(session);
        session.giveSong(SONG);
        await flush();
        useArrangementStore.getState().play();
        await flush();
        session.transports[0]!.answer({ ok: false, lines: [], reasons: ["'transport' is neither a request nor a node of the kind ctl.transport"] });
        await vi.waitFor(() => expect(session.transports).toHaveLength(2));
        session.transports[1]!.answer({ ok: true, lines: [], reasons: [] });
        await vi.waitFor(() => expect(session.transports.map((t) => t.words)).toEqual(['seek 0', 'seek 0', 'play']));
    });

    it('makes that transport at the tempo the song has by then', async () => {
        const session = new HeldSession();
        session.patch = docFromLines(['node t audio.poly']);
        attach(session);
        session.giveSong(SONG);
        await flush();
        useArrangementStore.getState().play();
        useArrangementStore.getState().apply([{ kind: 'setTempo', tempoBpm: 95 }]);
        await flush();
        expect(session.edits.flat()).toContain('node transport ctl.transport autoplay=0 bpm=95 per_bar=4 unit=4');
    });

    describe('a song that changes its tempo', () => {
        const slows = [{ tick: 0, bpm: 120 }, { tick: 7680, bpm: 120, glide: true }, { tick: 15360, bpm: 60 }];
        const MAP = '"tempo 0 120; tempo 8 120 ->; tempo 16 60"';
        const says = (session: HeldSession, bpm: number, { position = 1, map = 'given', meter = '4/4' } = {}) =>
            session.emit('transport', 'clock', `clock playing position=${position} bar=1 beat=1 bpm=${bpm} meter=${meter} loop=off count=0 map=${map} frame=0`);
        const song = () => useArrangementStore.getState().arrangement!;
        const opened = async (map?: string) => {
            const session = new HeldSession();
            if (map) session.patchOp(`set clock.map ${map}`);
            attach(session);
            session.giveSong(SONG);
            await flush();
            return session;
        };

        it('gives them to the transport, and takes them away again with an undo', async () => {
            const session = await opened();
            says(session, 120, { map: 'none' });
            useArrangementStore.getState().apply({ kind: 'setTempos', tempos: slows });
            await flush();
            expect(session.edits.filter((lines) => lines[0]!.includes('clock.map'))).toEqual([[`set clock.map ${MAP}`, 'set clock.bpm 120']]);
            // Where the song is slower, that is the tempo there and not another one of the song.
            says(session, 71.25, { position: 14 });
            expect(song()).toMatchObject({ tempoBpm: 120, tempos: slows });
            useArrangementStore.getState().undo();
            await flush();
            expect(session.edits.at(-1)).toEqual(['unset clock.map', 'set clock.bpm 120']);
            says(session, 120, { map: 'none' });
            expect(song().tempos).toBeUndefined();
            expect(song().tempoBpm).toBe(120);
            expect(session.transports.filter(({ words }) => words.startsWith('tempo'))).toEqual([]);
        });

        it('reads them with the song, and when somebody else changes them', async () => {
            const session = await opened(MAP);
            expect(song()).toMatchObject({ tempoBpm: 120, tempos: slows });
            session.patchOp('set clock.map "tempo 0 90; tempo 4 100"');
            expect(song()).toMatchObject({ tempoBpm: 90, tempos: [{ tick: 0, bpm: 90 }, { tick: 3840, bpm: 100 }] });
            expect(session.edits).toEqual([]);
            // Its meter is still the transport's to say.
            says(session, 95, { meter: '3/4' });
            expect(song()).toMatchObject({ tempoBpm: 90, timeSignature: [3, 4] });
        });

        it('leaves a map alone that says more than the song shows', async () => {
            const session = await opened('"tempo 0 100; meter 0 3/4"');
            says(session, 100, { meter: '3/4' });
            useArrangementStore.getState().apply({ kind: 'setTrackName', trackId: song().tracks[0]!.id!, name: 'Other' });
            await flush();
            expect(session.edits).toEqual([]);
            expect(song()).toMatchObject({ tempoBpm: 100, timeSignature: [3, 4] });
            expect(song().tempos).toBeUndefined();
        });

        it('makes the transport with them', async () => {
            const session = new HeldSession();
            session.patch = docFromLines(['node t audio.poly']);
            attach(session);
            session.giveSong(SONG);
            await flush();
            useArrangementStore.getState().apply({ kind: 'setTempos', tempos: slows });
            useArrangementStore.getState().play();
            await flush();
            expect(session.edits.flat()).toEqual([`node transport ctl.transport autoplay=0 bpm=120 per_bar=4 unit=4 map=${MAP}`]);
            expect(song().tempos).toEqual(slows);
        });
    });

    it('waits for the song that is being opened before it plays: what was begun before would be lost', async () => {
        const session = new HeldSession();
        attach(session);
        toggleCoreTransport(session as unknown as CoreSession);
        await flush();
        expect(useArrangementStore.getState()).toMatchObject({ arrangement: null, isPlaying: false });
        session.giveSong(SONG);
        await flush();
        expect(useArrangementStore.getState()).toMatchObject({ isPlaying: true });
        expect(useArrangementStore.getState().arrangement?.tracks.length).toBeGreaterThan(0);
    });

    it.each([
        ['while it stops', () => useArrangementStore.getState().stop()],
        ['while it plays', () => {}],
    ])('stands still, and blames nobody, when the transport goes with the last track %s', async (_when, first) => {
        const session = new HeldSession();
        attach(session);
        session.giveSong(SONG);
        await flush();
        useArrangementStore.getState().play();
        session.emit('transport', 'clock', 'clock playing position=1 bar=1 beat=2 bpm=120 meter=4/4 loop=off count=0 map=none goes=16@8 frame=0');
        await flush();
        expect(useArrangementStore.getState()).toMatchObject({ transportPending: null, comesNext: { toTick: 16 * 960, atTick: 8 * 960 } });
        vi.useFakeTimers();
        onTestFinished(() => void vi.useRealTimers());
        first();
        const gone = parseOp('del clock')!;
        applyOp(session.patch, gone);
        session.emit('op', gone, 'del clock', false);
        expect(useArrangementStore.getState()).toMatchObject({ isPlaying: false, transportPending: null, playheadTick: 0, comesNext: null });
        vi.advanceTimersByTime(2000);
        expect(useArrangementStore.getState().transportError).toBeNull();
    });

    it('does not play when stopped before the seek of a play is answered', async () => {
        const session = new HeldSession();
        attach(session);
        session.giveSong(SONG);
        await flush();
        useArrangementStore.getState().play();
        useArrangementStore.getState().stop();
        expect(session.transports.map((t) => t.words)).toEqual(['seek 0', 'pause', 'seek 0']);
        session.transports[0]!.answer(OK);
        await flush();
        expect(session.transports.map((t) => t.words)).toEqual(['seek 0', 'pause', 'seek 0']);
    });
});

describe('the mixer on a core session', () => {
    /** A track made before the mixer: its voice straight into an output set to half. */
    const legacy = () => {
        const session = new HeldSession();
        session.patch = docFromLines([
            'node clock ctl.transport autoplay=0',
            'node t timeline.track',
            'node v audio.poly',
            'node o audio.out volume=0.5',
            'wire t.notes -> v.notes',
            'wire v.audio -> o.audio',
        ]);
        return session;
    };
    const answerAll = async (session: HeldSession) => {
        for (let i = 0; i < 20; i++) {
            await flush();
            const waiting = session.requests.splice(0);
            if (!waiting.length && i > 2) break;
            for (const request of waiting) request.answer(OK);
        }
    };
    const said = (session: HeldSession, lines: string[]) => lines.push(...session.requests.map((r) => r.line));

    it('gives a track its strip when its fader first moves while another edit is on its way', async () => {
        const session = legacy();
        attach(session);
        session.giveSong(SONG);
        await flush();
        const store = useArrangementStore.getState();
        // An edit on its way: the fader's move is held back until it is answered.
        store.apply({ kind: 'setTrackName', trackId: 't', name: 'One' });
        await flush();
        expect(session.requests.map((r) => r.line)).toEqual(['song set t.name "One"']);
        store.beginGesture('Adjust track gain');
        store.previewGesture({ kind: 'setTrackGain', trackId: 't', gainDb: -6 });
        await flush();
        expect(session.requests).toHaveLength(1);
        session.requests.shift()!.answer(OK);
        await flush();
        await flush();
        // Sent once the edit is answered, the strip with it.
        expect(session.requests.map((r) => r.line)).toEqual(['song set t.gain 0.5011872']);
        await answerAll(session);
        const wires = session.edits.flat();
        expect(wires).toContain('wire t.gain -> o.volume');
        expect(wires).toContain('wire t.muted -> o.mute');
        // A few lines ahead of their answers, not one round trip each.
        expect(session.editOptions).toEqual(session.edits.map(() => ({ ahead: EDIT_LINES_AHEAD })));
        expect(session.patch.wires.get('o.volume')).toBe('t.gain');
        store.commitGesture();
        await answerAll(session);
    });

    it('does not carry an output\'s old volume over a gain set while the strip was on its way', async () => {
        const session = legacy();
        // Patch edits wait for the test to let them through.
        const held: Array<() => void> = [];
        const edit = session.edit.bind(session);
        session.edit = async (lines: string[]) => {
            await new Promise<void>((resolve) => held.push(resolve));
            return edit(lines);
        };
        attach(session);
        session.giveSong(SONG);
        await flush();
        const store = useArrangementStore.getState();
        const lines: string[] = [];
        const answer = async () => {
            for (let i = 0; i < 5; i++) {
                await flush();
                said(session, lines);
                for (const request of session.requests.splice(0)) request.answer(OK);
            }
        };
        // A pan change gives the track its strip, which carries the output's half into the song...
        store.apply({ kind: 'setTrackPan', trackId: 't', pan: -0.5 });
        await answer();
        // ...the strip's edit is on its way (made from a track with no gain) when the fader moves.
        expect(held.length).toBeGreaterThan(0);
        store.apply({ kind: 'setTrackGain', trackId: 't', gainDb: -0.5 });
        for (let i = 0; i < 10; i++) {
            held.splice(0).forEach((go) => go());
            await answer();
        }
        expect(session.patch.wires.get('o.volume')).toBe('t.gain');
        // The gain the hand set is the last one said: the old half is not carried over it.
        const gains = lines.filter((line) => line.startsWith('song set t.gain'));
        expect(gains).toEqual(['song set t.gain 0.9440609']);
    });

    it('gives a track with no strip its strip when a lane of its gain or pan is drawn, so the lane is heard', async () => {
        const session = legacy();
        attach(session);
        session.giveSong(SONG);
        await flush();
        const store = useArrangementStore.getState();
        // A lane of a node's input needs no strip: nothing is wired for it.
        store.apply({ kind: 'addAutomationLane', trackId: 't', index: 0, lane: { id: 'cut', ref: 'v.level', param: 0, points: [{ tick: 0, value: 0.2 }] } });
        await answerAll(session);
        expect(session.patch.wires.has('o.volume')).toBe(false);
        // A lane of its gain is heard through the strip: the track gets it.
        const ref = store.arrangement?.tracks[0]?.ref ?? 't';
        store.apply({ kind: 'addAutomationLane', trackId: 't', index: 1, lane: { id: 'vol', ref: `${ref}:output:gain`, param: 0, points: [{ tick: 0, value: -6 }] } });
        const lines: string[] = [];
        for (let i = 0; i < 20; i++) {
            await flush();
            said(session, lines);
            for (const request of session.requests.splice(0)) request.answer(OK);
        }
        expect(lines.some((line) => line.startsWith('song node vol automation') && line.includes('target="gain"'))).toBe(true);
        expect(session.patch.wires.get('o.volume')).toBe('t.gain');
        expect(session.patch.wires.get('o.mute')).toBe('t.muted');
        expect([...session.patch.wires.entries()].some(([to, from]) => from === 't.pan' && to.endsWith('.pan'))).toBe(true);
    });

    it('tells the lanes to read what they can move again when the patch is rewired', async () => {
        const session = legacy();
        attach(session);
        session.giveSong(SONG);
        await flush();
        const before = trackParamsRevision();
        // An op of another client is followed in a microtask, once for the ops told together.
        session.patchOp('wire t.gain -> o.volume');
        await Promise.resolve();
        expect(trackParamsRevision()).toBeGreaterThan(before);
        const wired = trackParamsRevision();
        session.patchOp('set o.mute 1');
        await Promise.resolve();
        expect(trackParamsRevision()).toBe(wired);
        session.patchOp('unwire o.volume');
        await Promise.resolve();
        expect(trackParamsRevision()).toBeGreaterThan(wired);
    });

    it('follows the ops of an edit under way once, when the edit has settled', async () => {
        const session = legacy();
        attach(session);
        session.giveSong(SONG);
        await flush();
        const before = trackParamsRevision();
        // The echoes of this page's own edit: nothing is read again until it settles.
        for (const line of ['wire t.gain -> o.volume', 'wire t.muted -> o.mute', 'unwire o.volume']) {
            const parsed = parseOp(line)!;
            applyOp(session.patch, parsed);
            session.emit('op', parsed, line, true);
        }
        await flush();
        expect(trackParamsRevision()).toBe(before);
        session.emit('settled');
        expect(trackParamsRevision()).toBe(before + 1);
        // Settled again with no op since: nothing to follow.
        session.emit('settled');
        expect(trackParamsRevision()).toBe(before + 1);
    });

    it('carries the output\'s old volume into a track with no gain of its own', async () => {
        const session = legacy();
        attach(session);
        session.giveSong(SONG);
        await flush();
        useArrangementStore.getState().apply({ kind: 'setTrackPan', trackId: 't', pan: -0.5 });
        const lines: string[] = [];
        for (let i = 0; i < 20; i++) {
            await flush();
            said(session, lines);
            for (const request of session.requests.splice(0)) request.answer(OK);
        }
        expect(lines).toContain('song set t.gain 0.5');
    });
});

describe('recording on a core session', () => {
    const armed = () => {
        const session = new HeldSession();
        session.patch = docFromLines(['node clock ctl.transport autoplay=0', 'node t timeline.track arm=1']);
        return session;
    };

    const opened = async (session: HeldSession) => {
        attach(session);
        session.giveSong(SONG);
        await flush();
    };

    it('shows the tracks the patch has armed once the song is read, and asks whether the engine records', async () => {
        const session = armed();
        await opened(session);
        expect(session.recordAsked).toBe(1);
        expect(useArrangementStore.getState().armedTrackIds).toEqual(['t']);
    });

    it('does not play a recording whose binding went away before the engine began it', async () => {
        const session = armed();
        await opened(session);
        await useArrangementStore.getState().record();
        await flush();
        const asked = session.requests.at(-1)!;
        expect(asked.line).toBe('record on');
        detach!();
        detach = null;
        useArrangementStore.setState({ recordError: null });
        asked.answer(OK);
        await flush();
        expect(session.transports.map((t) => t.words)).toEqual([]);
        // What the engine began for it is ended.
        expect(session.requests.at(-1)?.line).toBe('record off');
    });

    it('leaves the store alone when a recording asked before a detach is refused', async () => {
        const session = armed();
        await opened(session);
        await useArrangementStore.getState().record();
        await flush();
        detach!();
        detach = null;
        useArrangementStore.setState({ recordError: null });
        session.requests.at(-1)!.answer({ ok: false, lines: [], reasons: ['no'] });
        await flush();
        expect(useArrangementStore.getState().recordError).toBeNull();
    });

    it('does not play a recording of a document closed before the engine began it', async () => {
        const session = armed();
        await opened(session);
        await useArrangementStore.getState().record();
        await flush();
        const asked = session.requests.at(-1)!;
        useArrangementStore.getState().setArrangement(null);
        asked.answer(OK);
        await flush();
        expect(session.transports.map((t) => t.words)).toEqual(['pause']);
        expect(session.requests.at(-1)?.line).toBe('record off');
    });

    it('plays a recording nobody cancelled from where it was asked', async () => {
        const session = armed();
        await opened(session);
        await useArrangementStore.getState().record();
        await flush();
        session.requests.at(-1)!.answer(OK);
        await flush();
        expect(session.transports.map((t) => t.words)).toEqual(['seek 0']);
        session.transports[0]!.answer(OK);
        await flush();
        expect(session.transports.map((t) => t.words)).toEqual(['seek 0', 'play']);
    });

    it('ends a take before the playhead goes back: a seek while it records would begin another pass', async () => {
        const session = armed();
        await opened(session);
        await useArrangementStore.getState().record();
        await flush();
        session.requests.at(-1)!.answer(OK);
        await flush();
        session.transports[0]!.answer(OK);
        await flush();
        session.transports[1]!.answer(OK);
        await flush();
        expect(session.transports.map((t) => t.words)).toEqual(['seek 0', 'play']);
        useArrangementStore.getState().stop();
        for (let i = 0; i < 4; i++) {
            await flush();
            for (const request of [...session.requests, ...session.transports]) request.answer(OK);
        }
        expect(session.requests.map((r) => r.line)).toEqual(['record on', 'record off']);
        expect(session.transports.map((t) => t.words)).toEqual(['seek 0', 'play', 'pause', 'seek 0']);
    });

    it('does not start a recording stopped while it waited behind an edit', async () => {
        const session = armed();
        await opened(session);
        const store = useArrangementStore.getState();
        store.apply({ kind: 'setTrackName', trackId: 't', name: 'One' });
        await flush();
        expect(session.requests.map((r) => r.line)).toEqual(['song set t.name "One"']);
        await useArrangementStore.getState().record();
        useArrangementStore.getState().stop();
        session.requests[0]!.answer(OK);
        await flush();
        expect(session.requests.map((r) => r.line)).not.toContain('record on');
        expect(session.transports.map((t) => t.words)).not.toContain('play');
    });

    it('records with a transport that was only just made: it is asked again until it runs', async () => {
        const session = armed();
        session.patch = docFromLines(['node t timeline.track arm=1']);
        await opened(session);
        await useArrangementStore.getState().record();
        await flush();
        session.requests.at(-1)!.answer(OK);
        await flush();
        session.transports[0]!.answer({ ok: false, lines: [], reasons: ["'transport' is neither a request nor a node of the kind ctl.transport"] });
        await vi.waitFor(() => expect(session.transports).toHaveLength(2));
        session.transports[1]!.answer(OK);
        await vi.waitFor(() => expect(session.transports.map((t) => t.words)).toEqual(['seek 0', 'seek 0', 'play']));
        expect(useArrangementStore.getState().recordError).toBeNull();
    });

    it('ends a recording whose seek the transport refused, and says so', async () => {
        const session = armed();
        await opened(session);
        await useArrangementStore.getState().record();
        await flush();
        session.requests.at(-1)!.answer(OK);
        await flush();
        session.transports[0]!.answer({ ok: false, lines: [], reasons: ['no transport clock'] });
        await flush();
        expect(session.transports.map((t) => t.words)).toEqual(['seek 0']);
        expect(session.requests.at(-1)?.line).toBe('record off');
        expect(useArrangementStore.getState().isRecording).toBe(false);
        expect(useArrangementStore.getState().recordError).toContain('no transport clock');
    });

    it('ends a recording whose play the transport refused, and says so', async () => {
        const session = armed();
        await opened(session);
        await useArrangementStore.getState().record();
        await flush();
        session.requests.at(-1)!.answer(OK);
        await flush();
        session.transports[0]!.answer(OK);
        await flush();
        session.transports[1]!.answer({ ok: false, lines: [], reasons: ['gone'] });
        await flush();
        expect(session.requests.at(-1)?.line).toBe('record off');
        expect(useArrangementStore.getState().recordError).toContain('gone');
    });

    it('keeps a sound that was in the song before a take of the same bytes when the take is undone', async () => {
        const session = armed();
        const hex = 'ab'.repeat(32);
        const sound = `src_3aaudio_3a${hex}`;
        const blob = `blob:${hex}:rec.wav`;
        attach(session);
        session.giveSong([...SONG, `node ${sound} audio name="Old" sound=${blob} frames=4800 rate=48000 channels=1`]);
        await flush();
        // The engine puts in only a clip: the song has those bytes already.
        session.tell(`node take.sound clip track="t" source="${sound}" at=0 len=960`);
        session.emit('took', 't', 'take.sound', sound);
        await flush();
        expect(useArrangementStore.getState().arrangement?.tracks[0]?.clips.some((c) => c.id === 'take.sound')).toBe(true);
        useArrangementStore.getState().undo();
        const arr = useArrangementStore.getState().arrangement!;
        expect(arr.tracks[0]?.clips.some((c) => c.id === 'take.sound')).toBe(false);
        expect(Object.keys(arr.sources ?? {}).some((id) => id.startsWith('src:audio:'))).toBe(true);
    });

    /** With a part on another track to play to. */
    const openedWithDrums = async (session: HeldSession) => {
        attach(session);
        session.giveSong([...SONG, 'node d track name="Drums" order=1', 'node beat clip track="d" source="m" at=0 len=3840']);
        await flush();
    };

    it('lets a take played to the song go along with its tempo, in the same step of undo', async () => {
        const session = armed();
        const hex = 'ef'.repeat(32);
        const sound = `src_3aaudio_3a${hex}`;
        const sources = () => Object.values(useArrangementStore.getState().arrangement?.sources ?? {}).filter((source) => source.kind === 'audio');
        await openedWithDrums(session);
        session.tell(`node ${sound} audio name="New" sound=blob:${hex}:rec.wav frames=4800 rate=48000 channels=1`);
        session.tell(`node take.sound clip track="t" source="${sound}" at=960 len=960`);
        session.emit('took', 't', 'take.sound', sound);
        await flush();
        const { tempoBpm } = useArrangementStore.getState().arrangement!;
        expect(sources().map((source) => source.naturalBpm)).toEqual([tempoBpm]);
        useArrangementStore.getState().undo();
        expect(sources()).toEqual([]);
        useArrangementStore.getState().redo();
        expect(sources().map((source) => source.naturalBpm)).toEqual([tempoBpm]);
    });

    it('leaves a take its own speed when the tempo was turned while it was played', async () => {
        const session = armed();
        const sound = `src_3aaudio_3a${'ab'.repeat(32)}`;
        await openedWithDrums(session);
        session.emit('record', true);
        for (const bpm of [120, 133, 120]) session.emit('transport', 'clock', `clock playing position=1 bar=1 beat=2 bpm=${bpm} meter=4/4 loop=off count=0 map=none frame=0`);
        session.emit('record', false);
        session.tell(`node ${sound} audio name="New" sound=blob:${'ab'.repeat(32)}:rec.wav frames=4800 rate=48000 channels=1`);
        session.tell(`node take.sound clip track="t" source="${sound}" at=960 len=960`);
        session.emit('took', 't', 'take.sound', sound);
        await flush();
        const taken = Object.values(useArrangementStore.getState().arrangement?.sources ?? {}).filter((source) => source.kind === 'audio');
        expect(taken).toHaveLength(1);
        expect(taken[0]).not.toHaveProperty('naturalBpm');
    });

    it('takes away the sound a take made when the take is undone', async () => {
        const session = armed();
        const hex = 'cd'.repeat(32);
        const sound = `src_3aaudio_3a${hex}`;
        attach(session);
        session.giveSong(SONG);
        await flush();
        session.tell(`node ${sound} audio name="New" sound=blob:${hex}:rec.wav frames=4800 rate=48000 channels=1`);
        session.tell(`node take.sound clip track="t" source="${sound}" at=0 len=960`);
        session.emit('took', 't', 'take.sound', sound);
        await flush();
        useArrangementStore.getState().undo();
        const arr = useArrangementStore.getState().arrangement!;
        expect(Object.keys(arr.sources ?? {}).some((id) => id.startsWith('src:audio:'))).toBe(false);
    });

    it('holds what a hand switched until the engine answered it, whatever else changes meanwhile', async () => {
        const session = new HeldSession();
        attach(session);
        session.patchOp('node t timeline.track');
        session.giveSong(SONG);
        await flush();
        const answers: Array<() => void> = [];
        const edit = session.edit.bind(session);
        vi.spyOn(session, 'edit').mockImplementation(async (...asked) => {
            await new Promise<void>((resolve) => answers.push(resolve));
            return edit(...asked);
        });
        const store = () => useArrangementStore.getState();
        const seen = () => [store().clickEnabled, store().armedTrackIds];
        store().setClick(true);
        store().armTrack('t', true);
        // Another client's edit makes the page read the patch, which has neither yet.
        session.patchOp('node osc audio.sine');
        session.patchOp('node u timeline.track');
        await flush();
        expect(seen()).toEqual([true, ['t']]);
        // The next press goes by what is shown, and so switches off.
        store().setClick(!store().clickEnabled);
        for (let i = 0; i < 3; i++) {
            answers.shift()?.();
            await flush();
            expect(seen()).toEqual([false, ['t']]);
        }
        expect(answers).toEqual([]);
        // From then on the patch is what counts again.
        session.patchOp('unset t.arm');
        await flush();
        expect(seen()).toEqual([false, []]);
    });

    it('arms a track whose node came during an edit before Record asks the engine to record', async () => {
        // The edit that makes the track's node, held as the engine makes it: its ops told as its echo, the answer later.
        class SlowSession extends HeldSession {
            held: Array<{ lines: string[]; told: () => void; answer: () => void }> = [];
            override edit(lines: string[], taken?: unknown, options?: { together?: boolean; ahead?: number }): Promise<{ ok: boolean; undo: string[]; reasons: string[] }> {
                if (!lines.some((line) => line.startsWith('node t '))) return super.edit(lines, taken, options);
                this.edits.push([...lines]);
                this.editOptions.push(options);
                return new Promise((resolve) => this.held.push({
                    lines,
                    told: () => {
                        for (const line of lines) {
                            const parsed = parseOp(line)!;
                            applyOp(this.patch, parsed);
                            this.emit('op', parsed, line, true);
                        }
                    },
                    answer: () => {
                        resolve({ ok: true, undo: [], reasons: [] });
                        this.emit('settled');
                    },
                }));
            }
        }
        const session = new SlowSession();
        attach(session);
        session.giveSong(SONG);
        await flush();
        // A change of the track asks for its node.
        useArrangementStore.getState().apply({ kind: 'setTrackName', trackId: 't', name: 'One' });
        await flush();
        for (const asked of session.requests.splice(0)) asked.answer(OK);
        await flush();
        const making = session.held[0]!;
        expect(making.lines.some((line) => line.startsWith('node t timeline.track'))).toBe(true);
        // Its node is not made yet: arming waits for it.
        expect(useArrangementStore.getState().armTrack('t', true).ok).toBe(true);
        // The node is told, as the edit's echo, and Record is pressed before the edit is answered.
        making.told();
        await useArrangementStore.getState().record();
        making.answer();
        await flush();
        await flush();
        expect(session.requests.map((r) => r.line)).toContain('record on');
        // By then the track is armed: the take hears it from the start.
        expect(session.edits.flat()).toContain('set t.arm 1');
        expect(session.patch.nodes.get('t')?.sets.get('arm')).toBe('1');
    });

    it('makes one input for two tracks armed before the patch tells the first', async () => {
        const session = new HeldSession();
        session.patch = docFromLines(['node clock ctl.transport autoplay=0', 'node t timeline.track', 'node u timeline.track']);
        attach(session);
        session.giveSong([...SONG, 'node u track name="U" order=1']);
        await flush();
        const store = useArrangementStore.getState();
        expect(store.armTrack('t', true).ok).toBe(true);
        expect(store.armTrack('u', true).ok).toBe(true);
        await flush();
        await flush();
        const made = session.edits.flat().filter((line) => / keys\.in$/.test(line));
        expect(made).toEqual(['node keys keys.in']);
        expect(session.patch.wires.get('u.input')).toBe('keys.notes');
    });
});

describe('tracks made one after the other before the patch answers', () => {
    const HEX = 'ab'.repeat(32);
    const SOUND = { id: `src:audio:${HEX}`, kind: 'audio' as const, name: 'Kick', assetId: HEX, frames: 48_000, sampleRate: 48_000, channels: 1 };

    const answered = async (session: HeldSession) => {
        await flush();
        while (session.requests.length) {
            for (const request of session.requests.splice(0)) request.answer(OK);
            await flush();
        }
        await flush();
    };

    it('share one transport, a sound is heard, and a voice comes with the first notes', async () => {
        const session = new HeldSession();
        session.patch = docFromLines(['node keys keys.in', 'node synth audio.poly', 'node out audio.out', 'wire keys.notes -> synth.notes', 'wire synth.audio -> out.audio']);
        attach(session);
        session.giveSong([]);
        await flush();
        const store = useArrangementStore.getState();
        store.setArrangement({ name: 'S', tempoBpm: 120, ppq: 960, timeSignature: [4, 4], graph: { nodes: [], connections: [] }, tracks: [{ id: 'track-1', name: 'Synth', ref: 'synth', clips: [] }] });
        store.apply([
            { kind: 'addTrack', index: 1, track: { id: 'track-2', name: 'Kick', ref: 'track-2', clips: [] } },
            { kind: 'addSource', source: SOUND },
            { kind: 'addClip', trackId: 'track-2', clip: { id: 'clip-3', sourceId: SOUND.id, startTick: 0, lengthTick: 960 } },
        ]);
        store.apply([
            { kind: 'addSource', source: { id: 'm', kind: 'midi', name: 'M', lengthTick: 960, notes: [] } },
            { kind: 'addClip', trackId: 'track-2', clip: { id: 'clip-4', sourceId: 'm', startTick: 960, lengthTick: 960 } },
        ]);
        await answered(session);
        const made = () => session.edits.flat();
        expect(made().filter((line) => / ctl\.transport/.test(line))).toHaveLength(1);
        expect([...session.patch.wires.values()]).toContain('track-2.audio');
        expect(session.patch.wires.get('track-2-voice.notes')).toBe('track-2.notes');
        expect(made().filter((line) => line === 'node track-2-voice instrument.synth')).toHaveLength(1);
    });

    it('is heard on a track it is pulled onto, though the song showed it there while it was pulled', async () => {
        const session = new HeldSession();
        session.patch = docFromLines(['node keys keys.in', 'node synth audio.poly', 'node out audio.out', 'wire keys.notes -> synth.notes', 'wire synth.audio -> out.audio']);
        attach(session);
        session.giveSong([]);
        await flush();
        const store = useArrangementStore.getState();
        store.setArrangement({ name: 'S', tempoBpm: 120, ppq: 960, timeSignature: [4, 4], graph: { nodes: [], connections: [] }, tracks: [{ id: 'track-1', name: 'Synth', ref: 'synth', clips: [] }] });
        store.apply([
            { kind: 'addTrack', index: 1, track: { id: 'track-2', name: 'Kick', ref: 'track-2', clips: [] } },
            { kind: 'addSource', source: SOUND },
            { kind: 'addClip', trackId: 'track-2', clip: { id: 'clip-3', sourceId: SOUND.id, startTick: 0, lengthTick: 960 } },
        ]);
        // What the engine holds of it once all is answered.
        const kept = () => { session.song = songFromArrangement(useArrangementStore.getState().arrangement!); };
        kept();
        await answered(session);
        expect([...session.patch.wires.values()]).not.toContain('track-1.audio');
        store.beginGesture('Move');
        store.previewGesture({ kind: 'moveClip', clipId: 'clip-3', startTick: 480 });
        store.previewGesture({ kind: 'moveClip', clipId: 'clip-3', startTick: 0, trackId: 'track-1' });
        store.commitGesture();
        kept();
        await answered(session);
        expect([...session.patch.wires.values()]).toContain('track-1.audio');
    });

    it('play what each was made for, all the way: the second waits for the first and never lets go of its kit', async () => {
        const session = new HeldSession();
        session.patch = docFromLines(['node keys keys.in', 'node synth audio.poly', 'node kit audio.drums', 'node out audio.out', 'wire keys.notes -> synth.notes', 'wire synth.audio -> out.audio']);
        attach(session);
        session.giveSong([]);
        await flush();
        const store = useArrangementStore.getState();
        const refs = new Set<string>();
        onTestFinished(useArrangementStore.subscribe(({ arrangement }) => { refs.add(arrangement?.tracks[1]?.ref ?? 'kit'); }));
        store.setArrangement({ name: 'S', tempoBpm: 120, ppq: 960, timeSignature: [4, 4], graph: { nodes: [], connections: [] }, tracks: [{ id: 'track-1', name: 'Synth', ref: 'synth', clips: [] }] });
        store.apply([
            { kind: 'addTrack', index: 1, track: { id: 'track-2', name: 'Kit', ref: 'kit', clips: [] } },
            { kind: 'addSource', source: { id: 'm', kind: 'midi', name: 'M', lengthTick: 960, notes: [] } },
            { kind: 'addClip', trackId: 'track-2', clip: { id: 'clip-3', sourceId: 'm', startTick: 0, lengthTick: 960 } },
        ]);
        // What the engine holds of it once all is answered.
        session.song = docFromLines(['node song song name="S" ppq=960', 'node track-1 track name="Synth" order=0', 'node track-2 track name="Kit" order=1']);
        await answered(session);
        expect(session.patch.wires.get('synth.notes')).toBe('track-1.notes');
        expect(session.patch.wires.get('kit.notes')).toBe('track-2.notes');
        expect([...session.patch.nodes.keys()].filter((id) => id.startsWith('track-2-voice'))).toEqual([]);
        expect([...refs]).toEqual(['kit']);
        // Once it is there it follows its cables again.
        session.patchOp('unwire kit.notes');
        await flush();
        expect(useArrangementStore.getState().arrangement!.tracks[1]!.ref).toBe('track-2');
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

describe('the log an export waits on', () => {
    it('keeps a refusal until every wait that covers it has read it, then lets it go', async () => {
        const log = new EditLog();
        const one = log.queue();
        const two = log.queue();
        let settle: () => void = () => {};
        const queue = new Promise<void>((resolve) => { settle = resolve; });
        const first = log.wait(queue);
        const second = log.wait(queue);
        log.answer(one, 'refused one');
        log.answer(two);
        settle();
        expect(await first).toEqual(['refused one']);
        expect(await second).toEqual(['refused one']);
        expect(log.kept).toBe(0);
        // A wait that begins after an edit was answered does not hear of it.
        const three = log.queue();
        log.answer(three, 'refused three');
        expect(await log.wait(Promise.resolve())).toEqual([]);
        expect(log.kept).toBe(0);
    });

    it('keeps a refusal for a wait still running when another that covers it ends', async () => {
        const log = new EditLog();
        const one = log.queue();
        let settleEarly: () => void = () => {};
        let settleLate: () => void = () => {};
        const early = log.wait(new Promise<void>((resolve) => { settleEarly = resolve; }));
        const late = log.wait(new Promise<void>((resolve) => { settleLate = resolve; }));
        log.answer(one, 'refused one');
        settleEarly();
        expect(await early).toEqual(['refused one']);
        expect(log.kept).toBe(1);
        settleLate();
        expect(await late).toEqual(['refused one']);
        expect(log.kept).toBe(0);
    });
});
