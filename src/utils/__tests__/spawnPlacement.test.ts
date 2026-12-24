/** Where a new card goes: in sight, on nothing. */

import { beforeEach, describe, expect, it } from 'vitest';
import type { GraphNode } from '../../engine/types';
import { useCanvasStore } from '../../store/canvasStore';
import { useGraphStore } from '../../store/graphStore';
import { placeInSight } from '../canvasInSight';
import { freePlace, nextColumn, stepsBack, type CardBox } from '../spawnPlacement';

describe('the placement rule', () => {
    const CARD = { width: 200, height: 150 };
    const VIEW = { left: 0, top: 0, right: 1440, bottom: 900 };
    const covers = (a: CardBox, b: CardBox) => a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
    const inside = (box: CardBox) => box.x >= VIEW.left && box.y >= VIEW.top && box.x + box.width <= VIEW.right && box.y + box.height <= VIEW.bottom;

    it('returns the wish itself when nothing is there', () => {
        expect(freePlace({ x: 100, y: 50 }, CARD, [], VIEW)).toEqual({ x: 100, y: 50 });
    });

    it('finds a place of its own in sight for one card after another', () => {
        const placed: CardBox[] = [];
        for (let i = 0; i < 12; i += 1) {
            const next = { ...freePlace({ x: 100, y: 50 }, CARD, placed, VIEW), ...CARD };
            expect(placed.some((other) => covers(next, other)), `add ${i} covers a card`).toBe(false);
            expect(inside(next), `add ${i} is in sight`).toBe(true);
            placed.push(next);
        }
    });

    it('brings a card that would hang off the edge back in', () => {
        expect(inside({ ...freePlace({ x: 1300, y: 800 }, { width: 580, height: 380 }, [], VIEW), width: 580, height: 380 })).toBe(true);
    });

    it('sticks out a little where it does not fit whole', () => {
        // Room for all but 40 of its height, on the right.
        const placed = freePlace({ x: 0, y: 0 }, { width: 300, height: 400 }, [{ x: 0, y: 0, width: 1440, height: 500 }], VIEW);
        expect(placed.y).toBeGreaterThanOrEqual(532);
        expect(placed.y).toBeLessThan(560);
    });

    it('stands before what the card feeds, though there is a nearer place after it', () => {
        const there = [{ x: 0, y: 200, ...CARD, width: 530 }, { x: 600, y: 200, ...CARD }, { x: 870, y: 200, ...CARD }];
        const low = { ...VIEW, top: 150, bottom: 500 };
        expect(freePlace({ x: 600, y: 200 }, CARD, there, low).x).toBeGreaterThanOrEqual(1070);
        const before = { ...freePlace({ x: 600, y: 200 }, CARD, there, low, { before: 870 }), ...CARD };
        expect(before.x, 'in line with the card above it').toBe(600);
        expect(before.y).toBeGreaterThanOrEqual(382);
        // With no room before it, after it.
        const full = [{ x: 0, y: 0, width: 1070, height: 1400 }];
        expect(freePlace({ x: 600, y: 200 }, CARD, full, VIEW, { before: 870 }).x).toBeGreaterThanOrEqual(1070);
    });

    it('goes a little out of sight below, rather than behind what it feeds or far from it', () => {
        // The first three cards in a wide window, over an open timeline.
        const first = [{ x: 491, y: 180, width: 302, height: 209 }, { x: 861, y: 180, width: 262, height: 205 }, { x: 1197, y: 180, width: 232, height: 174 }];
        const sampler = { width: 278, height: 171 };
        for (const [left, right] of [[0, 1920], [400, 1500]] as const) {
            const { x, y } = freePlace({ x: 849, y: 180 }, sampler, first, { left, top: 0, right, bottom: 550 }, { before: 1197 });
            expect(x, 'in line with the synth above it').toBe(861);
            expect(Math.abs(y - 417)).toBeLessThan(9);
        }
    });

    it('stands right of what it hears, though that goes out of sight and there is room on the left', () => {
        const source = { x: 1200, y: 200, ...CARD };
        const heard = { ...freePlace({ x: 1424, y: 200 }, CARD, [source], VIEW, { after: 1400 }), ...CARD };
        expect(heard.x).toBeGreaterThanOrEqual(1400);
        expect(heard.y, 'in line with it').toBe(200);
        // One far out of sight does not take it along.
        expect(inside({ ...freePlace({ x: 5000, y: 200 }, CARD, [{ ...source, x: 4800 }], VIEW, { after: 5000 }), ...CARD })).toBe(true);
    });

    it('says from how much further away cards are seen together', () => {
        expect(stepsBack(VIEW, [{ x: 0, y: 0, ...CARD }, { x: 1000, y: 600, ...CARD }])).toBe(1);
        expect(stepsBack(VIEW, [{ x: 0, y: 0, ...CARD }, { x: 0, y: 1618, ...CARD }])).toBe(2);
    });

    it('begins another column where one more row would push the canvas further away, and what it feeds moves on', () => {
        const low = { ...VIEW, bottom: 440 };
        const boxes = new Map([['synth', { x: 300, y: 40, ...CARD }], ['piano', { x: 300, y: 222, ...CARD }], ['out', { x: 570, y: 40, ...CARD }], ['far', { x: 800, y: 40, ...CARD }]]);
        const under = { x: 300, y: 404, ...CARD };
        const next = nextColumn(boxes, ['out'], under, low)!;
        expect(next.at).toEqual({ x: 570, y: 40 });
        // The one in the way of what moves on moves on too; the rest stays.
        expect([...next.moved].map(([id, { x, y }]) => [id, x, y])).toEqual([['out', 840, 40], ['far', 1070, 40]]);
        expect(nextColumn(boxes, ['out'], under, VIEW), 'it is in sight there').toBeNull();
        expect(nextColumn(boxes, [], under, low), 'it feeds nothing').toBeNull();
        // Where the canvas is narrow and high, it is a row more.
        expect(nextColumn(boxes, ['out'], { ...under, y: 860 }, { ...VIEW, right: 600 })).toBeNull();
    });

    it('goes under what is there when nothing in sight is free, never onto it', () => {
        const wall = Array.from({ length: 40 }, (_, i) => ({ x: i * 40, y: i * 25, width: 1440, height: 900 }));
        const placed = { ...freePlace({ x: 0, y: 0 }, CARD, wall, VIEW), ...CARD };
        expect(wall.some((other) => covers(placed, other))).toBe(false);
    });
});

describe('a new card on the canvas', () => {
    const CARD = { width: 200, height: 150 };
    const holds = (id: string, parentId: string | null, position: { x: number; y: number }) =>
        useGraphStore.setState((state) => ({ nodes: new Map(state.nodes).set(id, { id, type: 'effect', category: 'effects', position, data: {}, ports: [], parentId, childIds: [] } as unknown as GraphNode) }));

    beforeEach(() => {
        useGraphStore.setState({ nodes: new Map() });
        useCanvasStore.setState({ canvasRect: { left: 0, top: 0, width: 1280, height: 800 }, pan: { x: 0, y: 0 }, zoom: 1 });
    });

    it('goes in the middle of what the person sees, and where they point when they do', () => {
        const middle = placeInSight(CARD, null);
        expect(middle.x + CARD.width / 2).toBeGreaterThan(400);
        expect(placeInSight(CARD, null, { x: 640, y: 400 })).toEqual({ x: 640, y: 400 });
    });

    it('makes way for the cards of its own level only', () => {
        const first = placeInSight(CARD, null);
        holds('a', null, first);
        expect(placeInSight(CARD, null)).not.toEqual(first);
        expect(placeInSight(CARD, 'a')).toEqual(first);
    });
});
