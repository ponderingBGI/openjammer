import { describe, expect, it } from 'vitest';
import { nearness } from '../leanIn';

const card = (x: number, y = 0) => ({ x, y, width: 200 });

describe('how near two cards are', () => {
    it('grows from nothing to touching as one is brought to the other', () => {
        const near = [500, 380, 330, 290, 240].map((x) => nearness(card(0), card(x)));
        expect(near[0]).toBe(0);
        for (let i = 1; i < near.length; i++) expect(near[i]!).toBeGreaterThanOrEqual(near[i - 1]!);
        expect(near[1]!).toBeGreaterThan(0);
        expect(near[1]!).toBeLessThan(1);
        expect(near.at(-1)).toBe(1);
    });

    it('is nothing for a card behind, one far above, and one laid over the other', () => {
        expect(nearness(card(240), card(0))).toBe(0);
        expect(nearness(card(0), card(240, 400))).toBe(0);
        expect(nearness(card(0), card(100))).toBe(0);
    });
});
