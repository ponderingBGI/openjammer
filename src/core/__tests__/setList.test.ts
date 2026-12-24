/** The set's order, and which song comes next. */

import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import type { CoreSession } from '../CoreSession';
import { useCoreRuntime } from '../coreRuntime';
import { setSongTransportDriver, useArrangementStore } from '../../store/arrangementStore';
import type { Arrangement } from '../../song/types';
import { useWebProject, type WebProjectActions } from '../web/webProjectStore';
import { useKeybindingsStore } from '../../store/keybindingsStore';
import { addSong, attachSetList, comesOn, goToSong, moveSong, putBeside, removeSong, songBeside, stepSong, useSetList } from '../setList';

const song = (id: string) => ({ id: `/${id}.oj`, name: id });
const [a, b, c] = ['a', 'b', 'c'].map(song) as [ReturnType<typeof song>, ReturnType<typeof song>, ReturnType<typeof song>];
const names = () => useSetList.getState().songs.map(({ name }) => name).join('');
const plays = (id: string) => useCoreRuntime.setState({ engine: { state: 'starting', patch: id, attempt: 1 } });

beforeEach(() => {
    useSetList.setState({ songs: [], last: null, pressed: null });
    plays(a.id);
});

describe('the order of a set', () => {
    it('begins with the project that plays, and is kept', () => {
        addSong(b, a);
        addSong(c, a);
        addSong(b, a);
        expect(names()).toBe('abc');
        expect(JSON.parse(localStorage.getItem('openjammer-set')!)).toMatchObject({ songs: [a, b, c] });
    });

    it('can be changed, and one song is no set', () => {
        useSetList.setState({ songs: [a, b, c] });
        moveSong(c.id, 0);
        expect(names()).toBe('cab');
        moveSong(c.id, 9);
        expect(names()).toBe('abc');
        removeSong(b.id);
        expect(names()).toBe('ac');
        removeSong(c.id);
        expect(names()).toBe('');
    });
});

describe('a song brought beside another', () => {
    it('begins a set with it, on the side it came to', () => {
        putBeside(b, a, true);
        expect(names()).toBe('ab');
        useSetList.setState({ songs: [] });
        putBeside(b, a, false);
        expect(names()).toBe('ba');
    });

    it('comes into the set there, or goes to that place in it', () => {
        useSetList.setState({ songs: [a, b] });
        putBeside(c, b, false);
        expect(names()).toBe('acb');
        putBeside(a, b, true);
        expect(names()).toBe('cba');
        // Beside one that is in no set nothing happens.
        putBeside(a, song('x'), true);
        expect(names()).toBe('cba');
    });
});

describe('the set of a page', () => {
    const open = vi.fn(async (_id: string) => {});
    beforeEach(() => {
        window.history.replaceState(null, '', '/?core=web');
        open.mockClear();
        useWebProject.setState({ id: b.id, actions: { open } as unknown as WebProjectActions });
        useSetList.setState({ songs: [a, b, c] });
    });
    afterEach(() => {
        useWebProject.setState({ id: null, actions: null });
        window.history.replaceState(null, '', '/');
    });

    it('goes on from the project it keeps, once', () => {
        expect(stepSong(1)).toBe(true);
        stepSong(1);
        expect(open.mock.calls).toEqual([[c.id]]);
        expect(useSetList.getState().pressed).toBe(c);
    });

    it('says why a song did not open, and goes on being pressed then', async () => {
        vi.spyOn(console, 'warn').mockImplementationOnce(() => {});
        open.mockRejectedValueOnce(new Error('it is gone'));
        await vi.waitFor(() => { if (!useSetList.getState().failed) stepSong(-1); expect(useSetList.getState().failed).toEqual({ id: a.id, why: 'it is gone', pressed: true }); });
        stepSong(1);
        expect(open.mock.calls).toEqual([[a.id], [c.id]]);
    });
});

describe('the song beside', () => {
    it('is the one before or after the one that plays', () => {
        expect(songBeside([a, b, c], b.id, null, 1)).toBe(c);
        expect(songBeside([a, b, c], b.id, null, -1)).toBe(a);
        expect(songBeside([a, b, c], c.id, null, 1)).toBeNull();
    });

    it('goes on where the set was left when another project was played between', () => {
        expect(songBeside([a, b, c], '/x.oj', b.id, 1)).toBe(c);
        expect(songBeside([a, b, c], '/x.oj', b.id, -1)).toBe(b);
        expect(songBeside([a, b, c], '/x.oj', null, 1)).toBe(a);
        expect(songBeside([a, b, c], '/x.oj', null, -1)).toBeNull();
    });
});

it('a song whose folder is a link is known by the path the engine gives it', () => {
    const linked = { ...b, path: '/really/b.oj' };
    expect(songBeside([a, linked, c], '/really/b.oj', null, 1)).toBe(c);
    useSetList.setState({ songs: [linked, c] });
    plays('/really/b.oj');
    removeSong(c.id);
    expect(names()).toBe('');
});

describe('the engine and the set', () => {
    /** An engine whose answers come when the test says so. */
    function engine(transport = '') {
        const heard = new Map<string, (rest: string) => void>();
        const asked: Array<{ line: string; ok: () => Promise<void> }> = [];
        const session = {
            status: 'live',
            patch: { nodes: new Map(transport ? [['t', { kind: 'ctl.transport' }]] : []), wires: new Map() },
            insides: new Map(),
            on: (event: string, tell: (rest: string) => void) => { heard.set(event, tell); return () => heard.delete(event); },
            transport: async () => ({ ok: true, lines: [{ head: 'transport', rest: transport }], reasons: [], gone: false }),
            request: (line: string) => new Promise((done) => {
                asked.push({ line, ok: async () => { done({ ok: true, lines: [], reasons: [], gone: false }); await settled(); } });
            }),
        };
        const says = (line: string) => heard.get('next')!(line);
        return { says, asked, lines: () => asked.map(({ line }) => line), stop: attachSetList(session as unknown as CoreSession) };
    }
    const settled = () => new Promise((done) => { setTimeout(done); });
    let stop = () => {};
    afterEach(() => stop());

    it('does not take the word on a song asked for before for the one asked for now', async () => {
        useSetList.setState({ songs: [a, b, c] });
        const now = engine();
        ({ stop } = now);
        goToSong(c);
        expect(now.lines()).toEqual(['next "/b.oj"', 'next "/c.oj"']);
        now.says('opens "/b.oj"');
        await now.asked[0]!.ok();
        now.says('opens "/c.oj"');
        await now.asked[1]!.ok();
        now.says('ready "/c.oj"');
        await settled();
        expect(now.lines()[2]).toBe('next go "/c.oj"');
        expect(useSetList.getState().songs).toEqual([a, b, c]);
    });

    it('says whether another project came: a new one that plays did, one that cannot be read did not', async () => {
        const now = engine();
        ({ stop } = now);
        const gone = comesOn(c);
        now.says('opens "/c.oj"');
        await now.asked[0]!.ok();
        now.says('failed "/c.oj" "no such file"');
        expect(await gone).toBe(false);
        expect(useSetList.getState().failed).toMatchObject({ id: c.id, pressed: true });

        const comes = comesOn(b);
        expect(now.lines().at(-1)).toBe('next "/b.oj"');
        now.says('opens "/b.oj"');
        await now.asked.at(-1)!.ok();
        now.says('ready "/b.oj"');
        await settled();
        expect(now.lines().at(-1)).toBe('next go "/b.oj"');
        plays(b.id);
        expect(await comes).toBe(true);
    });

    it('leaves the next song to another program that chose one, until it is pressed', async () => {
        useSetList.setState({ songs: [a, b] });
        const now = engine();
        ({ stop } = now);
        now.says('opens "/b.oj"');
        await now.asked[0]!.ok();
        now.says('ready "/b.oj"');
        expect(useSetList.getState().ready).toEqual({ id: b.id, opens: false });
        now.says('opens "/x.oj"');
        expect(useSetList.getState().ready).toBeNull();
        expect(now.lines()).toHaveLength(1);
        goToSong(b);
        expect(now.lines()[1]).toBe('next "/b.oj"');
    });

    it('counts a line in the bars of the song that plays, and goes on after the song that was heard', async () => {
        useSetList.setState({ songs: [a, b] });
        const now = engine('t playing position=5 bar=2 beat=5 meter=6/8 bpm=120');
        ({ stop } = now);
        now.says('ready "/b.oj"');
        await now.asked[0]!.ok();
        goToSong(b);
        await settled();
        // Eight bars of six eighths are 24 quarter notes.
        expect(now.lines()[1]).toBe('next go "/b.oj" play at 24');
        expect(useSetList.getState().last).toBeNull();
        plays(b.id);
        expect(useSetList.getState().last).toBe(b.id);
    });

    it('takes a press along that comes while the next page takes the place of this one', async () => {
        useSetList.setState({ songs: [a, b, c] });
        const leaves = engine();
        leaves.says('ready "/b.oj"');
        await leaves.asked[0]!.ok();
        goToSong(b);
        await settled();
        expect(leaves.lines()).toEqual(['next "/b.oj"', 'next go "/b.oj"']);
        // It is there, and pressed once more at once: on to the one after it.
        plays(b.id);
        stepSong(1);
        expect(useSetList.getState().pressed).toEqual(c);
        expect(leaves.lines()).toHaveLength(2);
        leaves.stop();
        useSetList.setState({ pressed: null });

        const comes = engine();
        ({ stop } = comes);
        expect(useSetList.getState().pressed).toEqual(c);
        comes.says('ready "/c.oj"');
        await comes.asked[0]!.ok();
        await settled();
        expect(comes.lines()).toEqual(['next "/c.oj"', 'next go "/c.oj"']);
    });

    it('hears what was pressed before it listened', () => {
        useSetList.setState({ songs: [a, b] });
        // The keys of the set are those of the desktop app.
        const { getBinding } = useKeybindingsStore.getState();
        useKeybindingsStore.setState({ getBinding: (id) => ({ key: id === 'set.next' ? 'PageDown' : 'PageUp' }) });
        onTestFinished(() => { useKeybindingsStore.setState({ getBinding }); });
        Object.assign(window, { __ojKeys: [new KeyboardEvent('keydown', { key: 'PageDown', code: 'PageDown' })] });
        ({ stop } = engine());
        expect(useSetList.getState().pressed).toEqual(b);
        expect('__ojKeys' in window).toBe(false);
    });

    it('waits for the end of the part it is in, not for a line that is there already, and calls off a jump to another part', async () => {
        const stays: (number | null)[] = [];
        setSongTransportDriver({ play() {}, pause() {}, seek() {}, loop() {}, lacks: () => '', goOn: (_, to) => stays.push(to) });
        useArrangementStore.getState().setArrangement({
            title: 'Live', tempoBpm: 120, timeSignature: [4, 4], ppq: 960, tracks: [], graph: { nodes: [], edges: [] },
            locations: [{ id: 'verse', name: 'Verse', kind: 'section', startTick: 0 }, { id: 'chorus', name: 'Chorus', kind: 'section', startTick: 48 * 960, endTick: 112 * 960 }],
        } as unknown as Arrangement);
        try {
            for (const [position, line] of [[5, 32], [31.8, 48], [40, 48], [47.8, 80]] as const) {
                useSetList.setState({ songs: [a, b], pressed: null, ready: null, waits: null });
                useArrangementStore.setState({ comesNext: { toTick: 0, atTick: 48 * 960 } });
                const now = engine(`t playing position=${position} bar=2 beat=1 meter=4/4 bpm=120`);
                now.says('ready "/b.oj"');
                await now.asked[0]!.ok();
                goToSong(b);
                await settled();
                expect(now.lines()[1]).toBe(`next go "/b.oj" play at ${line}`);
                now.stop();
            }
            expect(stays).toEqual([null, null, null, null]);
        } finally {
            setSongTransportDriver(null);
            useArrangementStore.setState({ arrangement: null, comesNext: null });
        }
    });
});
