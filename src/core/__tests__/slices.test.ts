import { describe, expect, it } from 'vitest';
import { cutsOf, pieceAt, pieceOf, pieces } from '../slices';

describe('the pieces of a slicer', () => {
    it('are of one length between the ends of the crop', () => {
        const cuts = cutsOf({ start: 0.5, end: 1 }, 4, [], 2);
        expect(cuts).toEqual([0.5, 0.625, 0.75, 0.875, 1]);
        expect([0.4, 0.5, 0.6249, 0.625, 0.99, 1].map((at) => pieceAt(cuts, at))).toEqual([null, 0, 0, 1, 3, null]);
        expect(pieceAt(cutsOf({ start: 1, end: 1 }, 4, [], 2), 1)).toBeNull();
    });

    it('begin at the strongest hits, and more of them at the next', () => {
        // Of two seconds: the one at the very start is the first piece.
        const hits = [1.5, 0.5, 0.02, 1];
        const whole = { start: 0, end: 1 };
        expect(cutsOf(whole, 3, hits, 2)).toEqual([0, 0.25, 0.75, 1]);
        expect(cutsOf(whole, 16, hits, 2)).toEqual([0, 0.25, 0.5, 0.75, 1]);
        expect(cutsOf({ start: 0.4, end: 0.7 }, 16, hits, 2)).toEqual([0.4, 0.5, 0.7]);
        expect(cutsOf({ start: 0.8, end: 1 }, 2, hits, 2)).toEqual([0.8, 0.9, 1]);
    });

    it('are played by every key, as the engine does', () => {
        expect([36, 37, 43, 44, 60, 35, 0].map((key) => pieceOf(key, 36, 8))).toEqual([0, 1, 7, 0, 0, 7, 4]);
        expect([0, 7.6, 900].map(pieces)).toEqual([1, 8, 64]);
    });
});
