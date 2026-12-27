import { afterEach, describe, expect, it, vi } from 'vitest';
import type { GraphNode } from '../../../engine/types';
import { Sockets } from '../sockets';

const card = (id: string, x: number, y: number, data = {}) => ({ id, type: 'effect', position: { x, y }, data, ports: [] }) as unknown as GraphNode;
const patch = (...cards: GraphNode[]) => new Map(cards.map((one) => [one.id, one]));

/** Measured: how often the page was asked where something is. */
let asked = 0;
function rect(element: HTMLElement, at: () => [x: number, y: number, width: number, height: number]) {
    element.getBoundingClientRect = () => {
        asked++;
        const [x, y, width, height] = at();
        return new DOMRect(x, y, width, height);
    };
}

/** A level at half its size, 10 px in from the left, with one card of 200 by 100 and its socket on the left edge. */
function page() {
    const level = document.createElement('div');
    level.innerHTML = '<div data-canvas-node-root="fx"><i data-node-id="fx" data-port-id="audio"></i></div>';
    const [root, socket] = [level.firstElementChild as HTMLElement, level.querySelector('i')!];
    const at = { x: 100, y: 40 };
    Object.defineProperty(level, 'offsetWidth', { value: 1000 });
    rect(level, () => [10, 0, 500, 400]);
    rect(root, () => [10 + at.x / 2, at.y / 2, 100, 50]);
    rect(socket, () => [10 + at.x / 2 - 4, at.y / 2 + 21, 8, 8]);
    return { level, at };
}

afterEach(() => { asked = 0; vi.unstubAllGlobals(); });

describe('where the sockets are', () => {
    it('measures a card once, and it goes with its card from then on', () => {
        const { level, at } = page();
        const sockets = new Sockets(() => level);
        const here = card('fx', 100, 40);
        expect(sockets.drawn(patch(here))).toBe(true);
        expect(sockets.at(here, 'audio')).toEqual({ x: 100, y: 90 });
        expect(sockets.boxes(patch(here)).get('fx')).toEqual({ x: 100, y: 40, width: 200, height: 100 });

        // Carried: drawn elsewhere before the page has it there.
        const measured = asked;
        const there = { ...here, position: { x: 300, y: 240 } };
        expect(sockets.at(there, 'audio')).toEqual({ x: 300, y: 290 });
        expect(sockets.boxes(patch(there)).get('fx')).toEqual({ x: 300, y: 240, width: 200, height: 100 });
        Object.assign(at, there.position);
        expect(sockets.drawn(patch(there))).toBe(false);
        expect(sockets.at(there, 'audio')).toEqual({ x: 300, y: 290 });
        expect(asked).toBe(measured);
    });

    it('measures it again once it is drawn another way, or is forgotten', () => {
        const { level } = page();
        const sockets = new Sockets(() => level);
        const here = card('fx', 100, 40);
        sockets.drawn(patch(here));
        sockets.at(here, 'audio');
        let measured = asked;
        const turned = { ...here, data: { cutoff: 2 } };
        expect(sockets.drawn(patch(turned))).toBe(true);
        sockets.at(turned, 'audio');
        expect(asked).toBeGreaterThan(measured);

        measured = asked;
        sockets.forget(['another']);
        sockets.at(turned, 'audio');
        expect(asked).toBe(measured);
        sockets.forget(['fx']);
        sockets.at(turned, 'audio');
        expect(asked).toBeGreaterThan(measured);
    });

    it('knows nothing of a card that is not on the page yet', () => {
        const { level } = page();
        const sockets = new Sockets(() => level);
        const both = patch(card('fx', 100, 40), card('late', 0, 0));
        sockets.drawn(both);
        expect(sockets.at(both.get('late')!, 'audio')).toBeNull();
        expect([...sockets.boxes(both).keys()]).toEqual(['fx']);
    });

    it('tells which cards got another size, and watches a card as long as it is there', () => {
        const [watched, tell] = [new Set<Element>(), { sized: (_: Element[]) => {} }];
        vi.stubGlobal('ResizeObserver', class {
            constructor(heard: (seen: { target: Element }[]) => void) { tell.sized = (targets) => heard(targets.map((target) => ({ target }))); }
            observe(element: Element) { watched.add(element); }
            unobserve(element: Element) { watched.delete(element); }
            disconnect() { watched.clear(); }
        });
        const { level } = page();
        const sockets = new Sockets(() => level);
        sockets.drawn(patch(card('fx', 100, 40)));
        const heard: string[][] = [];
        const stop = sockets.watch((cards) => heard.push(cards));
        const root = level.firstElementChild!;
        expect([...watched]).toEqual([root]);
        tell.sized([root]);
        expect(heard).toEqual([['fx']]);
        root.remove();
        sockets.drawn(patch());
        expect(watched.size).toBe(0);
        stop();
    });

    it('reuses cached DOM roots on non-structural data updates without rescanning all cards', () => {
        const { level } = page();
        const sockets = new Sockets(() => level);
        const here = card('fx', 100, 40, { cutoff: 1000 });
        sockets.drawn(patch(here));
        sockets.boxes(patch(here));
        const querySpy = vi.spyOn(level, 'querySelectorAll');
        try {
            const turned = { ...here, data: { cutoff: 2000 } };
            expect(sockets.drawn(patch(turned))).toBe(true);
            expect(querySpy).not.toHaveBeenCalled();
            expect(sockets.at(turned, 'audio')).toEqual({ x: 100, y: 90 });
        } finally {
            querySpy.mockRestore();
        }
    });

    it('refreshes roots and measures newly mounted culled cards when mounted() is called without changing the cards map', () => {
        const { level } = page();
        const sockets = new Sockets(() => level);
        const fx = card('fx', 100, 40);
        const culled = card('far', 400, 120);
        const cards = patch(fx, culled);
        sockets.drawn(cards);
        // `far` is initially unmounted (culled off-screen), so its socket cannot be measured yet.
        expect(sockets.at(culled, 'out')).toBeNull();
        expect(sockets.mounted()).toBe(false);

        // Panning brings `far` into the viewport and mounts its DOM root without changing `cards`.
        const farRoot = document.createElement('div');
        farRoot.dataset.canvasNodeRoot = 'far';
        rect(farRoot, () => [10 + 400 / 2, 120 / 2, 60, 40]);
        const farSocket = document.createElement('div');
        farSocket.dataset.nodeId = 'far';
        farSocket.dataset.portId = 'out';
        rect(farSocket, () => [10 + 520 / 2 - 3, 160 / 2 - 3, 6, 6]);
        farRoot.appendChild(farSocket);
        level.appendChild(farRoot);

        expect(sockets.mounted()).toBe(true);
        expect(sockets.mounted()).toBe(false);
        expect(sockets.at(culled, 'out')).toEqual({ x: 520, y: 160 });
    });
});

