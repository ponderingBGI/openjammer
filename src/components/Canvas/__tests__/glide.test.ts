import { describe, expect, it } from 'vitest';
import type { GraphNode } from '../../../engine/types';
import { goOn, setOut } from '../glide';

const cards = (places: Record<string, [number, number]>) => new Map(Object.entries(places).map(([id, [x, y]]) => [id, { id, position: { x, y } } as GraphNode]));
const none = new Map();

describe('a card moved by something else than the hand', () => {
    it('is seen where it was, and arrives without swinging past', () => {
        let ways = setOut(cards({ out: [0, 0], keys: [5, 5] }), cards({ out: [300, 0], keys: [5, 5], echo: [0, 0] }), none, false);
        expect([...ways]).toEqual([['out', { x: -300, y: 0, vx: 0, vy: 0 }]]);
        let nearest = -300;
        let frames = 0;
        for (; ways.size && frames < 200; frames++) {
            ways = goOn(ways, 1 / 60);
            const x = ways.get('out')?.x ?? 0;
            expect(x).toBeGreaterThanOrEqual(nearest);
            expect(x).toBeLessThanOrEqual(0);
            nearest = x;
        }
        expect(frames / 60).toBeLessThan(1);
    });

    it('turns round from where it is when it is moved again on the way', () => {
        const [a, b] = [cards({ out: [0, 0] }), cards({ out: [300, 0] })];
        const half = goOn(setOut(a, b, none, false), 0.1);
        const seen = 300 + half.get('out')!.x;
        const back = setOut(b, a, half, false).get('out')!;
        expect(back.x).toBeCloseTo(seen);
        expect(back.vx).toBe(half.get('out')!.vx);
    });

    it('is at its place at once under a hand, when it has only just come, by a rounding, and when a whole song is laid out', () => {
        const many = (x: number) => cards(Object.fromEntries(Array.from({ length: 80 }, (_, at) => [`n${at}`, [x, at]])));
        expect(setOut(cards({ out: [0, 0] }), cards({ out: [300, 0] }), none, true).size).toBe(0);
        expect(setOut(cards({ out: [0, 0] }), cards({ out: [300, 0] }), none, false, new Set(['out'])).size).toBe(0);
        expect(setOut(cards({ out: [0, 0] }), cards({ out: [0.6, 1] }), none, false).size).toBe(0);
        expect(setOut(many(0), many(300), none, false).size).toBe(0);
    });
});
