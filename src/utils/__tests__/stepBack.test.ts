/** The canvas steps back for what was made out of sight, and only then. */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { makeRoomFor } from '../../components/Canvas/cardRoom';
import { useCanvasStore } from '../../store/canvasStore';
import { getNodeDimensions, useGraphStore } from '../../store/graphStore';
import { canvasInSight } from '../canvasInSight';
import { stepBackFor } from '../stepBack';

const canvas = () => useCanvasStore.getState();
/** One card on the canvas; returns the box it is in. */
const put = (x: number, y: number) => {
    const node = { id: 'a', type: 'core', kind: 'audio.gain', position: { x, y }, parentId: null, data: {}, ports: [] };
    useGraphStore.setState({ nodes: new Map([['a', node]]) } as never);
    return { x, y, ...getNodeDimensions(node as never) };
};
const inView = (box: { x: number; y: number; width: number; height: number }) => {
    const view = canvasInSight()!;
    return box.x >= view.left && box.y >= view.top && box.x + box.width <= view.right && box.y + box.height <= view.bottom;
};

describe('stepping back', () => {
    beforeEach(() => {
        // At once, without the way there.
        vi.stubGlobal('matchMedia', () => ({ matches: true }));
        vi.stubGlobal('innerWidth', 1440);
        vi.stubGlobal('innerHeight', 900);
        useCanvasStore.setState({ pan: { x: 0, y: 0 }, zoom: 1, canvasRect: { left: 0, top: 50, width: 1440, height: 850 }, isDragging: false });
        useGraphStore.setState({ nodes: new Map() });
    });
    afterEach(() => {
        useGraphStore.setState({ nodes: new Map() });
        vi.unstubAllGlobals();
    });

    it('shows what was made, and still the cards that were in view', () => {
        const card = put(100, 60);
        const made = { x: 200, y: 700, width: 1500, height: 500 };
        stepBackFor(made);
        expect(canvas().zoom).toBeLessThan(1);
        expect([inView(card), inView(made)]).toEqual([true, true]);
    });

    it('comes no further away while there is empty canvas to give up', () => {
        const card = put(700, 400);
        const made = { x: 1100, y: 500, width: 700, height: 400 };
        stepBackFor(made);
        expect(canvas().zoom).toBe(1);
        expect([inView(card), inView(made)]).toEqual([true, true]);
    });

    it('goes as far as can be read for what is wider than that', () => {
        const card = put(100, 100);
        stepBackFor({ x: 200, y: 100, width: 4000, height: 500 });
        expect(canvas().zoom).toBeCloseTo(0.4);
        expect(inView(card)).toBe(true);
        expect(canvasInSight()!.right).toBeGreaterThan(3000);
    });

    it('shows what was made beside a view that is full and as far away as can be read', () => {
        const nodes = [0, 450, 900, 1350, 1800].map((y, i) => ({ id: `n${i}`, type: 'core', kind: 'audio.gain', position: { x: 300, y }, parentId: null, data: {}, ports: [] }));
        useGraphStore.setState({ nodes: new Map(nodes.map((node) => [node.id, node])) } as never);
        useCanvasStore.setState({ zoom: 0.4, pan: { x: 0, y: 30 } });
        const above = { x: 300, y: -320, width: 260, height: 200 };
        expect(inView(above)).toBe(false);
        stepBackFor(above);
        expect(canvas().zoom).toBeCloseTo(0.4);
        expect(inView(above)).toBe(true);
        const below = { x: 300, y: 2250, width: 260, height: 200 };
        stepBackFor(below);
        expect(inView(below)).toBe(true);
    });

    it('shows the beginning of what is far larger than the screen, below the cards that were in view', () => {
        const card = put(100, 60);
        const made = { x: 0, y: 700, width: 1500, height: 6000 };
        stepBackFor(made);
        expect(canvas().zoom).toBeCloseTo(0.4);
        expect(inView(card)).toBe(true);
        expect(canvasInSight()!.bottom).toBeGreaterThan(1500);
    });

    it('stays where it is for what is in view, under a hand, and when it would be too far to read', () => {
        put(100, 100);
        const { pan } = canvas();
        stepBackFor({ x: 100, y: 100, width: 300, height: 200 });
        stepBackFor({ x: 9000, y: 100, width: 300, height: 200 });
        useCanvasStore.setState({ isDragging: true });
        stepBackFor({ x: 200, y: 700, width: 1500, height: 500 });
        expect(canvas()).toMatchObject({ pan, zoom: 1 });
    });

    it('goes to what was made when nothing is in view', () => {
        const made = { x: 9000, y: 100, width: 300, height: 200 };
        stepBackFor(made);
        expect(canvas().zoom).toBe(1);
        expect(inView(made)).toBe(true);
    });

    it('comes after the room a card makes as it opens, which is no hand', () => {
        vi.useFakeTimers({ toFake: ['requestAnimationFrame', 'cancelAnimationFrame', 'performance'] });
        const card = put(100, 60);
        const made = { x: 200, y: 700, width: 1500, height: 500 };
        makeRoomFor('a');
        stepBackFor(made);
        expect(canvas().zoom).toBe(1);
        vi.advanceTimersByTime(500);
        expect([inView(card), inView(made)]).toEqual([true, true]);
        vi.useRealTimers();
    });

    it('goes on to what was made when a card is opened on the way there', () => {
        vi.useFakeTimers({ toFake: ['requestAnimationFrame', 'cancelAnimationFrame', 'performance'] });
        vi.stubGlobal('matchMedia', () => ({ matches: false }));
        const card = put(100, 60);
        const made = { x: 1500, y: 100, width: 900, height: 300 };
        stepBackFor(made);
        vi.advanceTimersByTime(100);
        expect(inView(made)).toBe(false);
        // Taller than the screen, so opening it moves the canvas too.
        const opened = document.body.appendChild(Object.assign(document.createElement('div'), { innerHTML: '<div></div>' }));
        opened.dataset.canvasNodeRoot = 'a';
        opened.firstElementChild!.getBoundingClientRect = () => {
            const { pan, zoom, canvasRect } = canvas();
            return { left: canvasRect.left + pan.x + card.x * zoom, top: canvasRect.top + pan.y + card.y * zoom, width: card.width * zoom, height: 1200 * zoom } as DOMRect;
        };
        makeRoomFor('a');
        vi.advanceTimersByTime(5000);
        expect([inView(card), inView(made)]).toEqual([true, true]);
        opened.remove();
        vi.useRealTimers();
    });

    it('stops where a hand takes the canvas on the way there', () => {
        vi.useFakeTimers({ toFake: ['requestAnimationFrame', 'cancelAnimationFrame', 'performance'] });
        vi.stubGlobal('matchMedia', () => ({ matches: false }));
        put(100, 60);
        stepBackFor({ x: 200, y: 700, width: 1500, height: 500 });
        vi.advanceTimersByTime(100);
        const pan = { x: 5, y: 5 };
        useCanvasStore.setState({ pan });
        vi.advanceTimersByTime(5000);
        expect(canvas().pan).toBe(pan);
        vi.useRealTimers();
    });
});
