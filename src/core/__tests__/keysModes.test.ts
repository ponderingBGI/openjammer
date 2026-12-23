import { describe, expect, it } from 'vitest';
import { docFromLines } from '../protocol';
import { keptMode, keysModes, lowestFreeMode, newKeysMode, nodeOfMode, rowsOf, rowsWith, unkeptMode, type KeysModel } from '../keysModes';

function model(patch: string[], layout: string[] = []): KeysModel {
    return { patch: docFromLines(patch), layout: docFromLines(layout) };
}

describe('the number keys of the keyboards', () => {
    it('takes the lowest free number from 2 to 9, and shares the first when all are taken', () => {
        expect(lowestFreeMode(new Set())).toBe(2);
        expect(lowestFreeMode(new Set([2, 3, 5]))).toBe(4);
        expect(lowestFreeMode(new Set([2, 3, 4, 5, 6, 7, 8, 9]))).toBe(2);
    });

    it('keeps the number a place keeps, gives the first holder a shared one, and numbers the rest in order', () => {
        const m = model(
            ['node a keys.in', 'node b keys.in', 'node c keys.in', 'node d audio.out', 'node e keys.in'],
            ['node a place key=5', 'node b place key=5', 'node e place key=12', 'node d place key=2'],
        );
        expect(keptMode(m, 'a')).toBe(5);
        expect(keptMode(m, 'e')).toBeUndefined();
        expect([...keysModes(m)]).toEqual([['a', 5], ['b', 2], ['c', 3], ['e', 4]]);
        expect(nodeOfMode(keysModes(m), 3)).toBe('c');
        expect(nodeOfMode(keysModes(m), 9)).toBeNull();
        expect(newKeysMode(m)).toBe(6);
        expect(newKeysMode(m, [6])).toBe(7);
        expect(unkeptMode(m, 'a')).toBeUndefined();
        expect(unkeptMode(m, 'b')).toBe(2);
        expect(unkeptMode(m, 'd')).toBeUndefined();
    });

    it('moves no number when another keyboard comes or goes', () => {
        const before = model(['node a keys.in', 'node b keys.in', 'node c keys.in'], ['node a place key=2', 'node b place key=3', 'node c place key=4']);
        const without = model(['node a keys.in', 'node c keys.in'], ['node a place key=2', 'node c place key=4']);
        expect(keysModes(without).get('c')).toBe(keysModes(before).get('c'));
        // The freed number goes to the next new one.
        expect(newKeysMode(without)).toBe(3);
    });
});

describe('the rows of a keyboard', () => {
    const level = (patch: string[], layout: string[] = [], kinds = new Map<string, { out: { inside: string[] }[] }>(), kind: string | null = null) => ({ kind, model: { patch: docFromLines(patch), layout: docFromLines(layout), kinds } });

    it('are those wired, all three where its notes are read too, and none on a piano', () => {
        const at = level(['node a keys.in', 'node b keys.in', 'node c keys.in', 'node v audio.voice', 'node w audio.voice', 'node x audio.voice', 'wire a.row2 -> v.notes', 'wire b.notes -> w.notes', 'wire c.row1 -> x.notes', 'wire c.notes -> x.gate']);
        expect(['a', 'b', 'c'].map((id) => rowsOf(at, id))).toEqual(['2', '', '123']);
    });

    it('inside a group one that leads out of it counts, and at the root no kind\'s outputs do', () => {
        const kinds = new Map([['group.1', { out: [{ inside: ['k.row1'] }, { inside: ['j.notes'] }] }]]);
        const nodes = ['node k keys.in', 'node j keys.in'];
        expect(['k', 'j'].map((id) => rowsOf(level(nodes, [], kinds, 'group.1'), id))).toEqual(['1', '']);
        expect(rowsOf(level(nodes, [], kinds), 'k')).toBe('');
    });

    it('are the ones chosen on its card before any wire, one more or one fewer with each press', () => {
        const at = (rows: number) => level(['node a keys.in', 'node v audio.voice', 'wire a.row2 -> v.notes'], [`node a place x=0 y=0 rows=${rows}`]);
        expect([rowsOf(at(13), 'a'), rowsOf(at(0), 'a')]).toEqual(['13', '2']);
        expect([rowsWith('', 3), rowsWith('3', 1), rowsWith('13', 3), rowsWith('1', 1)]).toEqual([3, 13, 1, 0]);
    });
});
