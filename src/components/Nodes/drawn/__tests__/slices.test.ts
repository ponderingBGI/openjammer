import { describe, expect, it } from 'vitest';
import { cutAt, pieceAt, pieceOf, pieces } from '../slices';

describe('the pieces of a slicer', () => {
    it('are of one length between the ends of the crop', () => {
        const crop = { start: 0.5, end: 1 };
        expect([0, 1, 2, 3, 4].map((piece) => cutAt(crop, 4, piece))).toEqual([0.5, 0.625, 0.75, 0.875, 1]);
        expect([0.4, 0.5, 0.6249, 0.625, 0.99, 1].map((at) => pieceAt(crop, 4, at))).toEqual([null, 0, 0, 1, 3, null]);
        expect(pieceAt({ start: 1, end: 1 }, 4, 1)).toBeNull();
    });

    it('are played by every key, as the engine does', () => {
        expect([36, 37, 43, 44, 60, 35, 0].map((key) => pieceOf(key, 36, 8))).toEqual([0, 1, 7, 0, 0, 7, 4]);
        expect([0, 7.6, 900].map(pieces)).toEqual([1, 8, 64]);
    });
});
