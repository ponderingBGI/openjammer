/** Which way cards go, and how far, when one between them is opened. */

import { afterEach, describe, expect, it, vi } from 'vitest';
import type { GraphNode } from '../../../engine/types';
import { useGraphStore } from '../../../store/graphStore';
import { asideOf, stepAside, waysAside, waysOff, type Box } from '../stepAside';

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

describe('cards that lie on the edge of another', () => {
    const off = (cards: Record<string, Box>) => Object.fromEntries(waysOff(new Map(Object.entries(cards))));

    it('stay where they are when none does', () => {
        expect(off({ a: card(0, 0), b: card(200, 0), c: card(0, 100), d: card(400, 40) })).toEqual({});
    });

    it('slide off it the short way, far enough for a cable to be seen', () => {
        expect(off({ wide: card(0, 0, 260), next: card(220, 10) })).toEqual({ next: { x: 80, y: 0 } });
        expect(off({ tall: card(0, 0, 200, 130), under: card(-30, 100) })).toEqual({ under: { x: 0, y: 70 } });
    });

    it('push those behind them along', () => {
        expect(off({ wide: card(0, 0, 260), next: card(220, 0), last: card(430, 0), beside: card(430, 300) })).toEqual({ next: { x: 80, y: 0 }, last: { x: 80, y: 0 } });
    });

    it('come free of each other one after another', () => {
        const ways = waysOff(new Map(Object.entries({ a: card(0, 0, 230), b: card(200, 0, 230), c: card(400, 0, 230), d: card(600, 0, 230) })));
        const at = ['a', 'b', 'c', 'd'].map((id, i) => i * 200 + (ways.get(id)?.x ?? 0));
        for (let i = 1; i < at.length; i++) expect(at[i]! - at[i - 1]!).toBeGreaterThanOrEqual(230);
    });

    it('stay where somebody laid them well over another', () => {
        expect(off({ under: card(0, 0), over: card(30, 20) })).toEqual({});
    });
});

describe('a song that opens with one card on the edge of another', () => {
    let stop = () => {};
    afterEach(() => {
        stop();
        document.body.replaceChildren();
        useGraphStore.setState({ nodes: new Map() });
        vi.unstubAllGlobals();
    });

    it('has it aside on the page as soon as it says so', () => {
        const frames: FrameRequestCallback[] = [];
        vi.stubGlobal('requestAnimationFrame', (run: FrameRequestCallback) => frames.push(run));
        const laid = { wide: 0, next: 220 };
        const roots = Object.keys(laid).map((id) => {
            const root = document.createElement('div');
            root.dataset.canvasNodeRoot = id;
            Object.defineProperties(root, { offsetWidth: { value: 260 }, offsetHeight: { value: 100 } });
            document.body.append(root);
            return root;
        });
        useGraphStore.setState({ nodes: new Map(Object.entries(laid).map(([id, x]) => [id, { id, type: 'effect', position: { x, y: 0 }, data: {}, ports: [] } as unknown as GraphNode])) });
        stop = stepAside(() => {}, () => {});
        // The first frame reads the cards, and none has come yet that moves them.
        frames.shift()!(0);
        expect(asideOf('next')).toEqual({ x: 80, y: 0 });
        expect(roots[1]!.style.getPropertyValue('translate')).toBe('80px');
    });
});
