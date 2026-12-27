import { act, cleanup, renderHook } from '@testing-library/react';
import { useContext } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { SightContext, type Sight } from '../../../core/inSight';
import type { GraphNode } from '../../../engine/types';
import { useCanvasStore } from '../../../store/canvasStore';
import { useGraphStore } from '../../../store/graphStore';
import { useUiViewStore } from '../../../store/uiViewStore';
import { CardInSight } from '../cardsInSight';

const at = (x: number, y: number) => new Map([['eq', { id: 'eq', type: 'plugin', position: { x, y }, data: {}, ports: [], connections: [] } as unknown as GraphNode]]);
const show = (): Sight => renderHook(() => useContext(SightContext), { wrapper: ({ children }) => <CardInSight id="eq">{children}</CardInSight> }).result.current;
const later = () => act(() => { vi.advanceTimersByTime(1000); });

beforeEach(() => {
    vi.useFakeTimers();
    useCanvasStore.setState({ pan: { x: 0, y: 0 }, zoom: 1, underDock: 0, canvasRect: { left: 0, top: 0, width: 1000, height: 800 } });
    useGraphStore.setState({ nodes: at(100, 100) });
});
afterEach(() => {
    cleanup();
    vi.useRealTimers();
    useCanvasStore.setState({ pan: { x: 0, y: 0 }, zoom: 1, underDock: 0, canvasRect: { left: 0, top: 0, width: 0, height: 0 } });
    useGraphStore.setState({ nodes: new Map() });
    useUiViewStore.setState({ surface: 'canvas' });
});

it('knows from the start whether a card is in the window', () => {
    expect(show().seen).toBe(true);
    cleanup();
    useGraphStore.setState({ nodes: at(4000, 100) });
    expect(show().seen).toBe(false);
});

it('has it seen at once as it comes, and lets it go a moment after it went', () => {
    const sight = show();
    act(() => { useCanvasStore.setState({ pan: { x: -3000, y: 0 } }); });
    expect(sight.seen).toBe(true);
    later();
    expect(sight.seen).toBe(false);
    act(() => { useCanvasStore.setState({ pan: { x: -800, y: 0 } }); });
    expect(sight.seen).toBe(true);
    // Out and in again, it has never been away.
    const told = vi.fn();
    sight.subscribe(told);
    act(() => { useCanvasStore.setState({ pan: { x: -3000, y: 0 } }); });
    act(() => { useCanvasStore.setState({ pan: { x: 0, y: 0 } }); });
    later();
    expect(told).not.toHaveBeenCalled();
});

it('has a card rest under the dock, as a tile, and while something else has the canvas’s place', () => {
    useGraphStore.setState({ nodes: at(100, 700) });
    const sight = show();
    for (const [away, back] of [
        [() => useCanvasStore.setState({ underDock: 400 }), () => useCanvasStore.setState({ underDock: 0 })],
        [() => useCanvasStore.setState({ zoom: 0.1 }), () => useCanvasStore.setState({ zoom: 1 })],
        [() => useUiViewStore.setState({ surface: 'studio' }), () => useUiViewStore.setState({ surface: 'canvas' })],
    ] as const) {
        act(away);
        later();
        expect(sight.seen).toBe(false);
        act(back);
        expect(sight.seen).toBe(true);
    }
});

it('does not query the DOM during pan or zoom updates', () => {
    const sight = show();
    const querySpy = vi.spyOn(document, 'querySelector');
    try {
        act(() => { useCanvasStore.setState({ pan: { x: -3000, y: 0 } }); });
        act(() => { useCanvasStore.setState({ pan: { x: -3500, y: -200 }, zoom: 0.75 }); });
        later();
        expect(sight.seen).toBe(false);
        expect(querySpy).not.toHaveBeenCalled();
    } finally {
        querySpy.mockRestore();
    }
});

