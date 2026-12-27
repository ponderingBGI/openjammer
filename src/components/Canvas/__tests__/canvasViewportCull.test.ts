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

    it('quantizes pan/zoom buckets identically across small pan steps and zooms within an octave while keeping pinned cards', () => {
        const b1 = visibleCanvasBounds({ x: -10, y: -20 }, 1, { width: 1280, height: 800 }, 0)!;
        const b2 = visibleCanvasBounds({ x: -50, y: -60 }, 1, { width: 1280, height: 800 }, 0)!;
        expect(b1).toEqual(b2);

        // Zooming around screen center (640, 400) from zoom=1.0 to 1.8 keeps the same world center and octave bucket -> 0 NodeCanvas re-renders.
        const anchorWorldX = (640 - -100) / 1;
        const anchorWorldY = (400 - -100) / 1;
        const z1 = visibleCanvasBounds({ x: 640 - anchorWorldX * 1.0, y: 400 - anchorWorldY * 1.0 }, 1.0, { width: 1280, height: 800 }, 0)!;
        const z2 = visibleCanvasBounds({ x: 640 - anchorWorldX * 1.8, y: 400 - anchorWorldY * 1.8 }, 1.8, { width: 1280, height: 800 }, 0)!;
        expect(z1).toEqual(z2);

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

    it('keeps tall measured cards and always-open port panels mounted when their bottom extends into the viewport', () => {
        const big = makeGridNodes(CULL_NODE_THRESHOLD + 50);
        // Card starts at y = 0 (far above viewport minY ~ 1500), but measured height is 2000px so its bottom reaches y = 2000.
        big.set('tall', { id: 'tall', type: 'effect', position: { x: 400, y: 0 }, data: {}, ports: [] } as unknown as GraphNode);
        big.set('panel-in', { id: 'panel-in', type: 'input-panel', position: { x: -5000, y: -5000 }, data: {}, ports: [] } as unknown as GraphNode);
        big.set('panel-out', { id: 'panel-out', type: 'output-panel', position: { x: 50000, y: 50000 }, data: {}, ports: [] } as unknown as GraphNode);
        const bounds = visibleCanvasBounds({ x: 0, y: -2600 }, 1, { width: 1280, height: 800 }, 0)!;
        expect(bounds.minY).toBeGreaterThan(700);
        expect(bounds.minY).toBeLessThan(2000);

        const withoutBoxes = cullCanvasNodes(big, bounds, new Set())!;
        expect(withoutBoxes.some((n) => n.id === 'tall')).toBe(false);
        expect(withoutBoxes.some((n) => n.id === 'panel-in')).toBe(true);
        expect(withoutBoxes.some((n) => n.id === 'panel-out')).toBe(true);

        const boxes = new Map([['tall', { width: 280, height: 2000 }]]);
        const withBoxes = cullCanvasNodes(big, bounds, new Set(), boxes)!;
        expect(withBoxes.some((n) => n.id === 'tall')).toBe(true);
    });
});
