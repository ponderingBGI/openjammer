import { describe, expect, it } from 'vitest';
import type { GraphNode } from '../../../engine/types';
import {
    CULL_NODE_THRESHOLD,
    cableIntersectsBounds,
    cullCanvasNodes,
    visibleCanvasBounds,
} from '../canvasViewportCull';

function makeGridNodes(count: number): Map<string, GraphNode> {
    const map = new Map<string, GraphNode>();
    for (let i = 0; i < count; i++) {
        const id = `n${i}`;
        map.set(id, {
            id,
            type: 'effect',
            position: { x: (i % 50) * 320, y: Math.floor(i / 50) * 260 },
            data: {},
            ports: [],
        } as unknown as GraphNode);
    }
    return map;
}

describe('canvasViewportCull', () => {
    it('never culls small patches or unmeasured viewports', () => {
        const small = makeGridNodes(CULL_NODE_THRESHOLD);
        const bounds = visibleCanvasBounds({ x: 0, y: 0 }, 1, { width: 1280, height: 800 }, 0);
        expect(bounds).not.toBeNull();
        expect(cullCanvasNodes(small, bounds, new Set())).toBeNull();

        const big = makeGridNodes(1000);
        expect(visibleCanvasBounds({ x: 0, y: 0 }, 1, { width: 0, height: 0 }, 0)).toBeNull();
        expect(cullCanvasNodes(big, null, new Set())).toBeNull();
    });

    it('quantizes pan/zoom buckets identically across small pan steps and culls far off-screen cards while keeping pinned cards', () => {
        const b1 = visibleCanvasBounds({ x: -10, y: -20 }, 1, { width: 1280, height: 800 }, 0)!;
        const b2 = visibleCanvasBounds({ x: -200, y: -250 }, 1, { width: 1280, height: 800 }, 0)!;
        expect(b1).toEqual(b2);

        const big = makeGridNodes(1000);
        const visible = cullCanvasNodes(big, b1, new Set(['n999']))!;
        expect(visible.length).toBeLessThan(120);
        expect(visible.some((n) => n.id === 'n0')).toBe(true);
        expect(visible.some((n) => n.id === 'n999')).toBe(true); // pinned far off-screen node stays mounted
    });

    it('culls off-screen cables while preserving spanning cables that cross through the viewport', () => {
        const bounds = visibleCanvasBounds({ x: -2000, y: -1000 }, 1, { width: 1280, height: 800 }, 0)!;
        // Far off-screen cable
        expect(cableIntersectsBounds([{ start: { x: 20000, y: 20000 }, end: { x: 20400, y: 20100 } }], undefined, bounds)).toBe(false);
        // Spanning cable whose endpoints are outside left/right but crosses right through the viewport
        expect(cableIntersectsBounds([{ start: { x: 0, y: 1200 }, end: { x: 5000, y: 1200 } }], undefined, bounds)).toBe(true);
        // Waypoint dipping into the viewport
        expect(cableIntersectsBounds([{ start: { x: 2500, y: 200 }, end: { x: 2800, y: 200 } }], [{ x: 2600, y: 1200 }], bounds)).toBe(true);
    });
});
