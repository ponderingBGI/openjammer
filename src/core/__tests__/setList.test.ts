/** The set's order, and which song comes next. */

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { CoreSession } from '../CoreSession';
import { useCoreRuntime } from '../coreRuntime';
import { nextPhrase } from '../songGrid';
import { addSong, attachSetList, goToSong, moveSong, removeSong, songBeside, useSetList } from '../setList';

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

    it('is changed by a drag, and is no set any more with only the song that plays', () => {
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

it('a song waits for the next line of eight bars, and not for one that is there already', () => {
    expect(nextPhrase(0, 4)).toBe(32);
    expect(nextPhrase(31, 4)).toBe(32);
    expect(nextPhrase(31.8, 4)).toBe(64);
    expect(nextPhrase(32, 4)).toBe(64);
    expect(nextPhrase(5, 3)).toBe(24);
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
});
