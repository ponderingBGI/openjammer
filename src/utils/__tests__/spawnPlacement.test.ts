/** Where a new card goes: in sight, on nothing. */

import { beforeEach, describe, expect, it } from 'vitest';
import type { GraphNode } from '../../engine/types';
import { useCanvasStore } from '../../store/canvasStore';
import { useGraphStore } from '../../store/graphStore';
import { placeInSight } from '../canvasInSight';
import { cableBetween, freePlace, isBehind, type CardBox } from '../spawnPlacement';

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
        const full = [{ x: 0, y: 0, width: 1070, height: 900 }];
        expect(freePlace({ x: 600, y: 200 }, CARD, full, VIEW, { before: 870 }).x).toBeGreaterThanOrEqual(1070);
    });

    it('goes where its own cable passes behind no card, though there is a nearer place', () => {
        const [looper, speaker] = [{ x: 600, y: 300, ...CARD }, { x: 1100, y: 300, ...CARD }];
        const behind = (at: { x: number; y: number }) => Number(isBehind(cableBetween({ ...at, ...CARD }, speaker), looper));
        const near = freePlace({ x: 300, y: 300 }, CARD, [looper, speaker], VIEW, { before: 1100 });
        expect([near, behind(near)]).toEqual([{ x: 300, y: 300 }, 1]);
        const clear = freePlace({ x: 300, y: 300 }, CARD, [looper, speaker], VIEW, { before: 1100 }, [], behind);
        expect(behind(clear)).toBe(0);
        // Where no place is clear, the nearest it is.
        expect(freePlace({ x: 300, y: 300 }, CARD, [looper, speaker], VIEW, { before: 1100 }, [], () => 1)).toEqual(near);
    });

    it('goes out of sight over the others or under them rather than have its cable pass behind a card', () => {
        // A bass for the speaker, as a real session had it: in sight there is room only at the top left.
        const [keys, synth, lowpass, speaker] = [40, 410, 742, 1012].map((x, i) => ({ x, y: 40, width: [302, 262, 190, 232][i]!, height: 205 })) as [CardBox, CardBox, CardBox, CardBox];
        const others = [keys, synth, lowpass, ...[[356, 285], [356, 522], [684, 285]].map(([x, y]) => ({ x: x!, y: y!, width: 258, height: 205 }))];
        const bass = { width: 258, height: 205 };
        const behind = (at: { x: number; y: number }) => others.filter((card) => isBehind(cableBetween({ ...at, ...bass }, speaker), card)).length;
        const placed = { ...freePlace({ x: 684, y: 40 }, bass, [...others, speaker], { left: -175, top: -70, right: 1264, bottom: 360 }, { before: 1012 }, [], behind), ...bass };
        expect([behind(placed), others.some((card) => covers(placed, card))]).toEqual([0, false]);
        expect(placed.x + placed.width, 'left of the speaker').toBeLessThanOrEqual(speaker.x);
    });

    it('takes a cable behind a card before it goes further out than the canvas can step back for', () => {
        const at = { x: 300, y: 300 };
        const [looper, speaker] = [{ x: 600, y: 300, ...CARD }, { x: 1100, y: 300, ...CARD }];
        // Only far above is it clear.
        const clearAt = (y: number) => freePlace(at, CARD, [looper, speaker], VIEW, { before: 1100 }, [], (place) => Number(place.y > y));
        const near = VIEW.top - (VIEW.bottom - VIEW.top) / 4;
        expect(clearAt(near).y).toBeLessThanOrEqual(near);
        expect(clearAt(VIEW.top - (VIEW.bottom - VIEW.top) * 0.6)).toEqual(at);
    });

    it('stands right of what it hears, though that goes out of sight and there is room on the left', () => {
        const source = { x: 1200, y: 200, ...CARD };
        const heard = { ...freePlace({ x: 1424, y: 200 }, CARD, [source], VIEW, { after: 1400 }), ...CARD };
        expect(heard.x).toBeGreaterThanOrEqual(1400);
        expect(heard.y, 'in line with it').toBe(200);
        // One far out of sight does not take it along.
        expect(inside({ ...freePlace({ x: 5000, y: 200 }, CARD, [{ ...source, x: 4800 }], VIEW, { after: 5000 }), ...CARD })).toBe(true);
    });

    it('keeps off a cable that runs where it would lie, but goes no further for it than its own size', () => {
        const cable = Array.from({ length: 73 }, (_, i) => ({ x: i * 20, y: 275 }));
        const beside = { ...freePlace({ x: 600, y: 200 }, CARD, [], VIEW, {}, cable), ...CARD };
        expect(cable.some(({ x, y }) => x > beside.x && x < beside.x + CARD.width && y > beside.y && y < beside.y + CARD.height)).toBe(false);
        expect(Math.abs(beside.y - 200)).toBeLessThan(CARD.height);
        expect(beside.x).toBe(600);
        const everywhere = Array.from({ length: 45 }, (_, row) => cable.map(({ x }) => ({ x, y: row * 20 }))).flat();
        expect(freePlace({ x: 600, y: 200 }, CARD, [], VIEW, {}, everywhere)).toEqual({ x: 600, y: 200 });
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
