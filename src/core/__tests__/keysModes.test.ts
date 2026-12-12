import { describe, expect, it } from 'vitest';
import { docFromLines } from '../protocol';
import { keptMode, keysModes, lowestFreeMode, newKeysMode, nodeOfMode, playsRows, playsRowsAt, unkeptMode, type KeysModel } from '../keysModes';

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
    it('a keys.in is played as rows once a wire reads one of its row outputs', () => {
        const patch = docFromLines(['node a keys.in', 'node b keys.in', 'node c keys.in', 'node v audio.voice', 'node w audio.voice', 'wire a.row2 -> v.notes', 'wire b.notes -> w.notes']);
        expect(playsRows({ patch }, 'a')).toBe(true);
        expect(playsRows({ patch }, 'b')).toBe(false);
        expect(playsRows({ patch }, 'c')).toBe(false);
    });

    it('a keys.in inside a group is played as rows when its row leads out to an output of the group', () => {
        const patch = docFromLines(['node k keys.in', 'node j keys.in']);
        const kinds = new Map([['group.1', { out: [{ inside: ['k.row1'] }, { inside: ['j.notes'] }] }]]);
        expect(playsRowsAt({ kind: 'group.1', model: { patch, kinds } }, 'k')).toBe(true);
        expect(playsRowsAt({ kind: 'group.1', model: { patch, kinds } }, 'j')).toBe(false);
        // A wire inside still counts, and at the root no kind's outputs do.
        const wired = docFromLines(['node k keys.in', 'node v audio.voice', 'wire k.row3 -> v.notes']);
        expect(playsRowsAt({ kind: 'group.1', model: { patch: wired, kinds: new Map() } }, 'k')).toBe(true);
        expect(playsRowsAt({ kind: null, model: { patch, kinds } }, 'k')).toBe(false);
    });
});
