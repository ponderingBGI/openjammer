/** Which way a cable goes when cards stand before it. */

import { cableHang, cablePoint, type CablePoint } from '@openjammer/oj-ui';
import { describe, expect, it } from 'vitest';
import type { CardBox } from '../../../utils/spawnPlacement';
import { waysAround, type CableRun } from '../cableWays';

const card = (x: number, y: number): CardBox => ({ x, y, width: 260, height: 205 });
/** From the right side of one card to the left side of another, as sockets sit. */
const run = (cards: Record<string, CardBox>, from: string, to: string): CableRun => {
    const [a, b] = [cards[from]!, cards[to]!];
    return { key: `${from}-${to}`, from, to, start: { x: a.x + a.width - 20, y: a.y + 64 }, end: { x: b.x + 20, y: b.y + 64 } };
};
const ways = (cards: Record<string, CardBox>, ...runs: CableRun[]) => waysAround(runs, new Map(Object.entries(cards)));
/** The cards a cable is drawn behind. */
function behind(cards: Record<string, CardBox>, { start, end, from, to }: CableRun, way?: readonly CablePoint[]): string[] {
    const hang = cableHang(start, end, way);
    return Object.entries(cards).flatMap(([id, { x, y, width, height }]) => {
        const hidden = id !== from && id !== to && Array.from({ length: 201 }, (_, i) => cablePoint(start, end, hang, i / 200)).some((at) => at.x > x && at.x < x + width && at.y > y && at.y < y + height);
        return hidden ? [id] : [];
    });
}

describe('the way of a cable', () => {
    it('is its own where nothing stands before it', () => {
        const cards = { a: card(0, 0), b: card(700, 100), c: card(350, 500) };
        expect(ways(cards, run(cards, 'a', 'b')).size).toBe(0);
    });

    it('goes between two cards, level there and in the middle of the gap', () => {
        const cards = { a: card(0, 120), b: card(330, 0), c: card(330, 237), out: card(660, 0) };
        const cable = run(cards, 'a', 'out');
        expect(behind(cards, cable)).not.toEqual([]);
        const way = ways(cards, cable).get(cable.key)!;
        expect(behind(cards, cable, way)).toEqual([]);
        expect(way.map(({ y }) => y)).toEqual([221, 221]);
    });

    it('goes past the outermost where there is no gap', () => {
        const cards = { a: card(0, 0), b: card(330, -10), c: card(330, 200), out: card(660, 0) };
        const cable = run(cards, 'a', 'out');
        const way = ways(cards, cable).get(cable.key)!;
        expect(behind(cards, cable, way)).toEqual([]);
        expect(Math.max(...way.map(({ y }) => y))).toBeLessThan(-10);
    });

    it('goes through a whole grid of cards, whatever two it hangs between', () => {
        const cards: Record<string, CardBox> = {};
        for (let column = 0; column < 4; column++) for (let row = 0; row < 4; row++) cards[`${column}${row}`] = card(column * 330, row * 237 + (column % 2) * 40);
        for (const from of Object.keys(cards)) {
            for (const to of Object.keys(cards)) {
                if (cards[to]!.x <= cards[from]!.x) continue;
                const cable = run(cards, from, to);
                expect(behind(cards, cable, ways(cards, cable).get(cable.key)), cable.key).toEqual([]);
            }
        }
    });

    it('lies beside the others that go through the same gap, in the order they come in', () => {
        const cards = { a: card(0, 0), b: card(0, 237), c: card(0, 474), up: { ...card(330, -400), height: 605 }, low: { ...card(330, 237), height: 605 }, out: card(660, 0) };
        const all = ways(cards, run(cards, 'c', 'out'), run(cards, 'a', 'out'), run(cards, 'b', 'out'));
        const heights = ['a', 'b', 'c'].map((id) => all.get(`${id}-out`)!.at(-1)!.y);
        expect(heights).toEqual([...heights].sort((a, b) => a - b));
        expect(new Set(heights).size).toBe(3);
        expect(heights[0]).toBeGreaterThan(205);
        expect(heights[2]).toBeLessThan(237);
    });

    it('is looked for again only where something changed', () => {
        const cards = { a: card(0, 120), b: card(330, 0), c: card(330, 237), out: card(660, 0) };
        const cable = run(cards, 'a', 'out');
        const last = { cards: '', of: new Map() };
        const boxes = new Map(Object.entries(cards));
        const first = waysAround([cable], boxes, last);
        const found = last.of.get(cable.key)!.found;
        expect(waysAround([cable], boxes, last)).toEqual(first);
        expect(last.of.get(cable.key)!.found, 'the same again').toBe(found);
        waysAround([{ ...cable, end: { ...cable.end, y: cable.end.y + 1 } }], boxes, last);
        expect(last.of.get(cable.key)!.found, 'its end moved').not.toBe(found);
        expect(waysAround([cable], new Map(Object.entries({ ...cards, b: card(330, -400), c: card(330, 600) })), last).size, 'the cards went away').toBe(0);
    });

    it('goes back in a loop: out to the right, through a gap, in from the left', () => {
        const cards = { a: card(700, 0), b: card(0, 0), c: card(350, 0) };
        const cable = run(cards, 'a', 'b');
        const way = ways(cards, cable).get(cable.key)!;
        expect(behind(cards, cable, way)).toEqual([]);
        expect(way[0]!.x, 'past the right side of its card').toBeGreaterThan(960);
        expect(way.at(-1)!.x, 'before the left side of the other').toBeLessThan(0);
        const under = { a: card(0, 0), b: card(0, 260) };
        const down = run(under, 'a', 'b');
        const [, first, second] = ways(under, down).get(down.key)!;
        expect(first!.y, 'between a card and the one under it').toBe(second!.y);
        expect(first!.y).toBeGreaterThan(205);
        expect(first!.y).toBeLessThan(260);
    });

    it('goes back through a whole grid of cards, behind none of them, its own two included', () => {
        const cards: Record<string, CardBox> = {};
        for (let column = 0; column < 4; column++) for (let row = 0; row < 4; row++) cards[`${column}${row}`] = card(column * 330, row * 237 + (column % 2) * 40);
        for (const from of Object.keys(cards)) {
            for (const to of Object.keys(cards)) {
                if (from === to || cards[to]!.x > cards[from]!.x) continue;
                const cable = run(cards, from, to);
                const way = ways(cards, cable).get(cable.key)!;
                expect(behind(cards, cable, way), cable.key).toEqual([]);
                const level = way.slice(1, -1);
                for (const own of [cards[from]!, cards[to]!]) {
                    expect(level.every(({ y }) => y <= own.y || y >= own.y + own.height) || level.every(({ x }) => x <= own.x || x >= own.x + own.width), cable.key).toBe(true);
                }
            }
        }
    });

    it('is somewhere also where the cards of a row stand a hair apart, as they are measured while the canvas moves', () => {
        // The height it goes back at is the first card's, a hair from the edge of the two it passes.
        for (const hair of [0.000009, -0.000009, 0.009, -0.009]) {
            const cards = { first: card(0, 40 + hair), to: card(330, 40), from: card(660, 40), last: card(990, 293) };
            const cable = run(cards, 'from', 'to');
            const way = ways(cards, cable).get(cable.key)!;
            expect(way.every(({ x, y }) => Number.isFinite(x) && Number.isFinite(y)), `${hair}: ${JSON.stringify(way)}`).toBe(true);
            expect(behind(cards, cable, way)).toEqual([]);
        }
    });

    it('is looked for again when one of its own cards grows, and minds no card in a hand', () => {
        const cards = { a: card(0, 0), b: card(0, 260) };
        const cable = run(cards, 'a', 'b');
        const last = { cards: '', of: new Map() };
        waysAround([cable], new Map(Object.entries(cards)), last, new Set(['a']));
        const found = last.of.get(cable.key)!.found;
        waysAround([cable], new Map(Object.entries({ ...cards, a: { ...cards.a, width: 400 } })), last, new Set(['a']));
        expect(last.of.get(cable.key)!.found).not.toBe(found);
        const before = { a: card(0, 120), held: card(330, 100), out: card(660, 120) };
        const past = run(before, 'a', 'out');
        expect(waysAround([past], new Map(Object.entries(before))).size).toBe(1);
        expect(waysAround([past], new Map(Object.entries(before)), undefined, new Set(['held'])).size).toBe(0);
    });

    it('stays as it is where there is no way through', () => {
        // It ends under a card that lies on the one it goes to.
        const buried = { a: card(0, 0), b: card(700, 0), c: card(500, 0) };
        expect(ways(buried, run(buried, 'a', 'b')).size).toBe(0);
        // Two that touch or lie on each other: no long way around both.
        for (const b of [card(262, 0), card(100, 150), card(0, 207)]) {
            const touching = { a: card(0, 0), b };
            expect(ways(touching, run(touching, 'a', 'b')).size).toBe(0);
        }
    });

    it('routes many crossing and loop-back cables cleanly across a larger grid', () => {
        const cards: Record<string, CardBox> = {};
        const runs: CableRun[] = [];
        for (let col = 0; col < 10; col++) {
            for (let row = 0; row < 6; row++) {
                cards[`c${col}_${row}`] = card(col * 330, row * 240 + (col % 2) * 30);
            }
        }
        for (let col = 0; col < 8; col++) {
            for (let row = 0; row < 6; row++) {
                runs.push(run(cards, `c${col}_${row}`, `c${col + 2}_${(row + 1) % 6}`));
            }
        }
        runs.push(run(cards, 'c5_2', 'c2_2'));
        const routed = ways(cards, ...runs);
        expect(routed.size).toBeGreaterThan(0);
        for (const cable of runs) {
            const way = routed.get(cable.key);
            if (!way) continue;
            expect(way.every(({ x, y }) => Number.isFinite(x) && Number.isFinite(y)), cable.key).toBe(true);
            expect(behind(cards, cable, way), cable.key).toEqual([]);
        }
    });
});

