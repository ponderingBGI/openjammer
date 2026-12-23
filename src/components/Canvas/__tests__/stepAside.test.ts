/** Which way cards go, and how far, when one between them is opened. */

import { describe, expect, it } from 'vitest';
import { waysAside, type Box } from '../stepAside';

const card = (x: number, y: number, width = 200, height = 100): Box => ({ x, y, width, height });
const closed = card(0, 0);
const open = card(0, 0, 200, 400);
const ways = (others: Record<string, Box>, from = open, was = closed) => Object.fromEntries(waysAside(from, was, new Map(Object.entries(others))));

describe('cards beside one that is opened', () => {
    it('stay where they are when it does not reach them', () => {
        expect(ways({ right: card(220, 0), under: card(0, 420), over: card(0, -110), aslant: card(205, 150) })).toEqual({});
    });

    it('go on the way they lie, until it is clear of them', () => {
        expect(ways({ under: card(20, 160) })).toEqual({ under: { x: 0, y: 260 } });
        expect(ways({ right: card(230, 0) }, card(0, 0, 300, 100))).toEqual({ right: { x: 90, y: 0 } });
        expect(ways({ left: card(-230, 0) }, card(-80, 0, 280, 100))).toEqual({ left: { x: -70, y: 0 } });
    });

    it('come no nearer and go no further off than they lay', () => {
        expect(ways({ under: card(0, 106) })).toEqual({ under: { x: 0, y: 300 } });
    });

    it('come out from under it when they lay there', () => {
        expect(ways({ half: card(0, 60) })).toEqual({ half: { x: 0, y: 360 } });
    });

    it('push those behind them, and none beside those', () => {
        expect(ways({ first: card(0, 120), second: card(50, 230), beside: card(260, 230), far: card(0, 900) })).toEqual({
            first: { x: 0, y: 300 },
            second: { x: 0, y: 300 },
        });
    });

    it('end their pushing in a crowd that lies all over itself', () => {
        const crowd = Object.fromEntries(Array.from({ length: 40 }, (_, i) => [`c${i}`, card(i * 7, 90 + (i % 5) * 30)]));
        const all = ways(crowd);
        for (const { x, y } of Object.values(all)) expect(Number.isFinite(x + y)).toBe(true);
    });
});
