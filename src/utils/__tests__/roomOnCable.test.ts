import { describe, expect, it } from 'vitest';
import { roomOnCable } from '../roomOnCable';
import type { CardBox } from '../spawnPlacement';

const box = (x: number, y: number, width = 240, height = 180): CardBox => ({ x, y, width, height });
const SIZE = { width: 200, height: 200 };
const apart = (one: CardBox, two: CardBox) => one.x + one.width <= two.x || two.x + two.width <= one.x || one.y + one.height <= two.y || two.y + two.height <= one.y;

describe('a card on a cable', () => {
    it('stands in the middle, level with the two it joins, when there is room', () => {
        const { at, moved } = roomOnCable(new Map([['synth', box(0, 100)], ['out', box(840, 100)]]), 'synth', 'out', SIZE)!;
        expect(at).toEqual({ x: 440, y: 100 });
        expect(moved.size).toBe(0);
    });

    it('moves on what stands too close, with all to its right, and covers nothing', () => {
        const cards = new Map([['keys', box(-300, 100)], ['synth', box(0, 100)], ['out', box(320, 100)], ['lamp', box(600, 500)]]);
        const { at, moved } = roomOnCable(cards, 'synth', 'out', SIZE)!;
        expect([...moved.keys()]).toEqual(['out', 'lamp']);
        expect(moved.get('lamp')!.x - 600).toBe(moved.get('out')!.x - 320);
        for (const [id, card] of cards) expect(apart({ ...at, ...SIZE }, { ...card, ...moved.get(id) })).toBe(true);
        expect(at.y).toBe(100);
    });

    it('goes beside a card that stands in between, and moves nothing for a cable that runs down or back', () => {
        const between = new Map([['synth', box(0, 100)], ['other', box(440, 60)], ['out', box(840, 100)]]);
        const free = roomOnCable(between, 'synth', 'out', SIZE)!;
        for (const card of between.values()) expect(apart({ ...free.at, ...SIZE }, card)).toBe(true);
        // One far below and a little to the right leaves room as it is.
        for (const to of [box(20, 400), box(-600, 100), box(320, 1000), box(320, -900)]) {
            const cards = new Map([['synth', box(0, 100)], ['out', to]]);
            const { at, moved } = roomOnCable(cards, 'synth', 'out', SIZE)!;
            expect(moved.size).toBe(0);
            for (const card of cards.values()) expect(apart({ ...at, ...SIZE }, card)).toBe(true);
        }
    });
});
