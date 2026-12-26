import { describe, expect, it } from 'vitest';
import { meaningOf, Meanings, piecesOf, type Table } from '../words';

/** Three directions: dark, bright, and a piece that goes on a word. */
const table: Table = {
    pieces: new Map(['cave', 'dark', 'sun', '##ny', 'über', 'uber', ',', '洞'].map((piece, n) => [piece, n])),
    rows: Int8Array.from([100, 0, 10, 100, 0, 0, 0, 100, 0, 0, 50, 50, 1, 1, 1, 0, 0, 100, 0, 0, 1, 90, 0, 0]),
    scales: new Float32Array(8).fill(0.01),
    dims: 3,
};

describe('what words mean', () => {
    it('takes a word apart into the longest pieces the table has', () => {
        expect(piecesOf(table, 'Sunny cave')).toEqual([2, 3, 0]);
        expect(piecesOf(table, 'Über,洞')).toEqual([5, 6, 7]);
    });
    it('passes over a word it has no pieces for, and says nothing of none', () => {
        expect(piecesOf(table, 'sunxx dark')).toEqual([1]);
        expect(meaningOf(table, 'xyz')).toBeNull();
        expect(meaningOf(table, '')).toBeNull();
    });
    it('finds what is nearest by any way it is said, and leaves out what is far', () => {
        const all = new Meanings(table);
        all.hold([{ id: 'lamp', says: ['sun'] }, { id: 'reverb', says: ['sun', 'cave'] }, { id: 'none', says: ['xyz'] }]);
        expect(all.near('dark').map(({ id }) => id)).toEqual(['reverb']);
        expect(all.near('xyz')).toEqual([]);
    });
});
