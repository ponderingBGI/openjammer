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

    it('runs back as it hangs, and stays as it is where there is no way through', () => {
        const back = { a: card(700, 0), b: card(0, 0), c: card(350, 0) };
        expect(ways(back, run(back, 'a', 'b')).size).toBe(0);
        // It ends under a card that lies on the one it goes to.
        const buried = { a: card(0, 0), b: card(700, 0), c: card(500, 0) };
        expect(ways(buried, run(buried, 'a', 'b')).size).toBe(0);
    });
});
