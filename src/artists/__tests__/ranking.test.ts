import { expect, it } from 'vitest';
import { ranked, shared } from '../ranking';

it('ranks artists by how much they were heard, however their files write them', () => {
    const heard = [
        { artist: 'Lea', title: 'Nacht', much: 100 },
        { artist: 'LEA feat. Mo', title: 'Ufer', much: 200 },
        { artist: 'Burial & Four Tet', title: 'Moth', much: 250 },
        { artist: 'Various Artists', title: 'Mix', much: 900 },
    ];
    expect(ranked(heard)).toEqual([
        { key: 'lea', name: 'Lea', much: 300, titles: ['Ufer', 'Nacht'] },
        { key: 'burial & four tet', name: 'Burial & Four Tet', much: 250, titles: ['Moth'] },
    ]);
    // Once it is known that these are two, each has half of it.
    const known = { 'burial & four tet': [{ name: 'Burial' }, { name: 'Four Tet' }] };
    expect(ranked([...heard, { artist: 'Four Tet', title: 'Baby', much: 10 }], known).map(({ name, much }) => [name, much])).toEqual([['Lea', 300], ['Four Tet', 135], ['Burial', 125]]);
});

it('shares an amount in round parts that make the whole of it', () => {
    const among = [{ key: 'a', much: 50 }, { key: 'b', much: 31 }, { key: 'c', much: 17 }, { key: 'd', much: 2 }];
    const parts = shared(20, among);
    expect([...parts]).toEqual([['a', 10], ['b', 6.5], ['c', 3.5]]);
    for (const amount of [1, 7.35, 19.99, 20, 33, 100, 2000]) {
        const all = [...shared(amount, among).values()];
        expect(all.reduce((sum, one) => sum + one, 0)).toBeCloseTo(amount, 6);
        expect(Math.min(...all)).toBeGreaterThan(0);
    }
    expect(shared(20, [...Array(40)].map((_, i) => ({ key: String(i), much: 1 }))).size).toBeLessThanOrEqual(10);
    expect(shared(0, among).size).toBe(0);
    expect(shared(20, []).size).toBe(0);
});
