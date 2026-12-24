/** The step back to the whole level (`showWhole.ts`), with frames given by hand. */

import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { GraphNode } from '../../../engine/types';
import { useCanvasNavigationStore } from '../../../store/canvasNavigationStore';
import { useCanvasStore } from '../../../store/canvasStore';
import { useGraphStore } from '../../../store/graphStore';
import { flyTo, showAll, showWhole } from '../showWhole';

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

it('goes back to where the canvas was when it is asked for again there', () => {
    cards([100, 100], [6000, 9000]);
    const before = { pan: { x: -5000, y: -8000 }, zoom: 1 };
    useCanvasStore.setState(before);
    showAll();
    vi.advanceTimersByTime(4000);
    expect(view().zoom).toBeLessThan(0.1);
    showAll();
    vi.advanceTimersByTime(4000);
    expect(view()).toEqual(before);
});

it('goes back to no other place once the canvas was moved from there', () => {
    cards([100, 100], [6000, 9000]);
    showAll();
    vi.advanceTimersByTime(4000);
    const whole = view();
    useCanvasStore.getState().panBy({ x: 40, y: 0 });
    showAll();
    vi.advanceTimersByTime(4000);
    expect(view().pan.x).toBeCloseTo(whole.pan.x);
    expect(view().zoom).toBeCloseTo(whole.zoom);
});

it('flies to one card, until it is as large as it is and in the middle', () => {
    cards([100, 100], [6000, 9000]);
    showAll();
    vi.advanceTimersByTime(4000);
    flyTo('n1');
    vi.advanceTimersByTime(4000);
    expect(view().zoom).toBe(1);
    const { x, y } = useCanvasStore.getState().canvasToScreen({ x: 6000, y: 9000 });
    expect(x > 100 && x < 600 && y > 50 && y < 500).toBe(true);
});

it('knows the cards it comes to from the beginning to the end of the way out of the tiles, and only then', () => {
    cards([100, 100], [6000, 9000]);
    const flight = () => useCanvasStore.getState().flight;
    showAll();
    vi.advanceTimersByTime(4000);
    expect(flight()).toBeNull();
    const far = view().zoom;
    flyTo('n1');
    expect(flight()).toMatchObject({ near: 1, far });
    expect([...flight()!.ids]).toEqual(['n1']);
    vi.advanceTimersByTime(200);
    expect([...flight()!.ids]).toEqual(['n1']);
    vi.advanceTimersByTime(4000);
    expect(flight()).toBeNull();
    // Back again it is the one that is left.
    showAll();
    expect([...flight()!.ids]).toEqual(['n1']);
    vi.advanceTimersByTime(4000);
    expect(flight()).toBeNull();
});

it('is no flight any more once a hand has the canvas, also before it was seen to begin', () => {
    cards([100, 100], [6000, 9000]);
    showAll();
    useCanvasStore.getState().panBy({ x: 40, y: 0 });
    vi.advanceTimersByTime(4000);
    expect(useCanvasStore.getState().flight).toBeNull();
    expect(view()).toEqual({ pan: { x: 40, y: 56 }, zoom: 1 });
    showAll();
    vi.advanceTimersByTime(200);
    useCanvasStore.getState().panBy({ x: 40, y: 0 });
    const { pan } = view();
    vi.advanceTimersByTime(4000);
    expect(useCanvasStore.getState().flight).toBeNull();
    expect(view().pan).toEqual(pan);
});

it('is no flight where the cards stay cards', () => {
    cards([100, 100], [2000, 100]);
    showWhole();
    expect(useCanvasStore.getState().flight).toBeNull();
});
