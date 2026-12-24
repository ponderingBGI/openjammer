/** The step back to the whole level (`showWhole.ts`), with frames given by hand. */

import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { GraphNode } from '../../../engine/types';
import { useCanvasNavigationStore } from '../../../store/canvasNavigationStore';
import { useCanvasStore } from '../../../store/canvasStore';
import { useGraphStore } from '../../../store/graphStore';
import { showAll, showWhole } from '../showWhole';

const view = () => ({ pan: useCanvasStore.getState().pan, zoom: useCanvasStore.getState().zoom });
const cards = (...at: Array<[number, number]>) => useGraphStore.setState({ nodes: new Map(at.map(([x, y], n) => [`n${n}`, { id: `n${n}`, type: 'effect', category: 'effects', position: { x, y }, data: {}, ports: [], parentId: null } as unknown as GraphNode])) });
const HOME = { pan: { x: 0, y: 56 }, zoom: 1 };

beforeEach(() => {
    vi.useFakeTimers({ toFake: ['requestAnimationFrame', 'cancelAnimationFrame', 'performance'] });
    vi.stubGlobal('innerWidth', 1000);
    vi.stubGlobal('innerHeight', 700);
    useCanvasNavigationStore.setState({ currentViewNodeId: null });
    useCanvasStore.setState({ ...HOME, canvasRect: { left: 0, top: 0, width: 1000, height: 700 } });
});
afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
});

it('stays when all of it is seen', () => {
    cards([100, 100], [400, 100]);
    showWhole();
    vi.advanceTimersByTime(2000);
    expect(view()).toEqual(HOME);
});

it('glides back until all of it is seen, from where the canvas is', () => {
    cards([100, 100], [2000, 100]);
    showWhole();
    expect(view()).toEqual(HOME);
    vi.advanceTimersByTime(100);
    const { zoom } = view();
    expect(zoom).toBeLessThan(1);
    vi.advanceTimersByTime(3000);
    expect(view().zoom).toBeLessThan(zoom);
    expect(useCanvasStore.getState().canvasToScreen({ x: 2000, y: 100 }).x).toBeLessThan(1000);
});

it('leaves the canvas to a hand that moves it meanwhile', () => {
    cards([100, 100], [2000, 100]);
    showWhole();
    vi.advanceTimersByTime(100);
    useCanvasStore.getState().setPan({ x: 7, y: 7 });
    vi.advanceTimersByTime(3000);
    expect(view().pan).toEqual({ x: 7, y: 7 });
});

it('finds the cards again from a corner of the canvas that has none, and comes no closer than they are', () => {
    cards([100, 100], [400, 100]);
    useCanvasStore.setState({ pan: { x: -9000, y: 4000 }, zoom: 0.4 });
    showAll();
    vi.advanceTimersByTime(4000);
    expect(view().zoom).toBe(1);
    const { x, y } = useCanvasStore.getState().canvasToScreen({ x: 100, y: 100 });
    expect(x > 0 && x < 1000 && y > 0 && y < 800).toBe(true);
});
