/** The set's order, and which song comes next. */

import { beforeEach, describe, expect, it } from 'vitest';
import { useCoreRuntime } from '../coreRuntime';
import { nextPhrase } from '../songGrid';
import { addSong, moveSong, removeSong, songBeside, useSetList } from '../setList';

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
