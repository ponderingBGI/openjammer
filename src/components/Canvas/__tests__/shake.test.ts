/** Which movements of a hand are a shake. */

import { describe, expect, it } from 'vitest';
import { Shake } from '../shake';

/** The hand goes from place to place, each stroke in this many milliseconds; how many times that was a shake. */
function shaken(places: Array<[number, number]>, stroke = 100): number {
    const shake = new Shake();
    let [found, now] = [0, 0];
    let [x, y] = places[0]!;
    shake.to({ x, y }, now);
    for (const [toX, toY] of places.slice(1)) {
        const [fromX, fromY] = [x, y];
        for (let i = 1; i <= 8; i++) {
            [x, y, now] = [fromX + ((toX - fromX) * i) / 8, fromY + ((toY - fromY) * i) / 8, now + stroke / 8];
            if (shake.to({ x, y }, now)) found++;
        }
    }
    return found;
}

describe('a shake', () => {
    it('is to and fro and to and fro, in any direction', () => {
        expect(shaken([[0, 0], [60, 0], [-40, 5], [50, 0], [-30, 0]])).toBe(1);
        expect(shaken([[0, 0], [0, 50], [4, -40], [0, 50], [0, -30]])).toBe(1);
        expect(shaken([[0, 0], [40, 40], [-30, -30], [40, 40], [-30, -30]])).toBe(1);
    });

    it('is not a long way, nor one that overshoots and comes back', () => {
        expect(shaken([[0, 0], [800, 300]])).toBe(0);
        expect(shaken([[0, 0], [400, 0], [350, 0], [380, 0]])).toBe(0);
    });

    it('is not a tremble, nor a slow to and fro', () => {
        expect(shaken([[0, 0], [15, 0], [-15, 0], [15, 0], [-15, 0], [15, 0], [-15, 0]])).toBe(0);
        expect(shaken([[0, 0], [60, 0], [-40, 0], [60, 0], [-40, 0]], 600)).toBe(0);
    });

    it('begins anew once it was one', () => {
        expect(shaken([[0, 0], [60, 0], [-40, 0], [60, 0], [-40, 0], [60, 0]])).toBe(1);
        expect(shaken([[0, 0], [60, 0], [-40, 0], [60, 0], [-40, 0], [60, 0], [-40, 0], [60, 0]])).toBe(2);
    });
});
