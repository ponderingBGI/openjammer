import { describe, expect, it } from 'vitest';
import { farness, paintedAt } from '../farness';

describe('how far away the cards are', () => {
    it('is nothing near by, and one step more each time they get much smaller', () => {
        expect([2, 1, 0.75].map(farness)).toEqual([undefined, undefined, undefined]);
        expect([0.7, 0.5, 0.25].map(farness)).toEqual([1, 2, 3]);
    });
});

describe('how large the cables are painted', () => {
    it('is as they are seen, or a little larger, and the same for a stretch of a zoom', () => {
        expect(paintedAt(1)).toBe(1);
        for (let zoom = 0.1; zoom <= 2; zoom += 0.01) {
            expect(paintedAt(zoom) / zoom).toBeGreaterThan(0.999);
            expect(paintedAt(zoom) / zoom).toBeLessThan(1.42);
        }
        expect(paintedAt(0.13)).toBe(paintedAt(0.17));
    });
});
