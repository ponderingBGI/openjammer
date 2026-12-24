import { describe, expect, it } from 'vitest';
import { farness, isFar, paintedAt, paintedNow } from '../farness';

describe('how far away the cards are', () => {
    it('is nothing near by, and one step more each time they get much smaller', () => {
        expect([2, 1, 0.75].map(farness)).toEqual([undefined, undefined, undefined]);
        expect([0.7, 0.5, 0.25, 0.2, 0.1, 0.03].map(farness)).toEqual([1, 2, 3, 4, 5, 6]);
    });

    it('is so far that a card is a tile once nothing on it could be read', () => {
        expect([1, 0.3, 0.22].map(isFar)).toEqual([false, false, false]);
        expect([0.2, 0.03].map(isFar)).toEqual([true, true]);
    });
});

describe('how large the cables are painted', () => {
    it('is as they are seen, or a little larger, and the same for a stretch of a zoom', () => {
        expect(paintedAt(1)).toBe(1);
        for (let zoom = 0.01; zoom <= 2; zoom += 0.01) {
            expect(paintedAt(zoom) / zoom).toBeGreaterThan(0.999);
            expect(paintedAt(zoom) / zoom).toBeLessThan(1.42);
        }
        expect(paintedAt(0.13)).toBe(paintedAt(0.17));
    });

    it('changes only a few times in a flight, and is never far from as they are seen', () => {
        const flight = { near: 1, far: 0.03, ids: new Set<string>() };
        const sizes = new Set<number>();
        for (let zoom = flight.far; zoom <= flight.near; zoom += 0.01) {
            const painted = paintedNow({ zoom, flight });
            sizes.add(painted);
            expect(Math.max(painted / zoom, zoom / painted)).toBeLessThan(2.01);
        }
        expect(sizes.size).toBeLessThan(5);
        expect(paintedNow({ zoom: 0.13, flight: null })).toBe(paintedAt(0.13));
    });
});
