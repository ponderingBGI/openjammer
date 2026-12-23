/** Adding from the field: every card lands in sight, on nothing, and is chosen. */

import { renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { freePlace, type CardBox } from '../../../utils/spawnPlacement';
import { useCommandSources } from '../useCommandSources';
import { getCommand, _resetForTests } from '../../../store/commandRegistry';
import { useGraphStore } from '../../../store/graphStore';
import { useCanvasStore } from '../../../store/canvasStore';
import { useHistoryStore } from '../../../store/historyStore';

function resetGraph(): void {
    useGraphStore.setState({
        nodes: new Map(),
        connections: new Map(),
        connectionsByNode: new Map(),
        rootNodeIds: [],
        selectedNodeIds: new Set(),
        selectedConnectionIds: new Set(),
        clipboard: null,
        version: 0,
    });
    useHistoryStore.getState().clear();
    // A viewport with a real centre, so `viewportCenter()` is a fixed point —
    // which is precisely the condition that made every add collide.
    useCanvasStore.setState({
        canvasRect: { left: 0, top: 0, width: 1280, height: 800 },
        pan: { x: 0, y: 0 },
        zoom: 1,
    });
}

beforeEach(() => {
    _resetForTests();
    resetGraph();
});
afterEach(() => _resetForTests());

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

    it('goes under what is there when nothing in sight is free, never onto it', () => {
        const wall = Array.from({ length: 40 }, (_, i) => ({ x: i * 40, y: i * 25, width: 1440, height: 900 }));
        const placed = { ...freePlace({ x: 0, y: 0 }, CARD, wall, VIEW), ...CARD };
        expect(wall.some((other) => covers(placed, other))).toBe(false);
    });
});

describe('three adds from the palette', () => {
    it('produce three distinct positions, none occluding another', () => {
        renderHook(() => useCommandSources());

        // No `ctx` — this is exactly what the palette passes.
        for (const type of ['looper', 'library', 'sampler']) {
            getCommand(`node.add.${type}`)!.run({} as never);
        }

        const positions = [...useGraphStore.getState().nodes.values()]
            .filter((node) => node.parentId === null)
            .map((node) => node.position);
        expect(positions).toHaveLength(3);

        const keys = new Set(positions.map((point) => `${point.x},${point.y}`));
        expect(keys.size, 'three adds, three coordinates').toBe(3);
        for (const a of positions) {
            for (const b of positions) {
                if (a !== b) expect(Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y)), 'cards are visibly apart').toBeGreaterThan(24);
            }
        }
    });

    it('still honours the right-click point — the menu was never broken', () => {
        renderHook(() => useCommandSources());

        getCommand('node.add.looper')!.run({ point: { x: 640, y: 400 } } as never);
        const [node] = [...useGraphStore.getState().nodes.values()];
        expect(node!.position).toEqual({ x: 640, y: 400 });
    });

    /*
     * U12 / HA-07 — the add's own confirmation.
     *
     * Measured across seven probes: `selected: 0` after every add, no toast, no
     * announcement. `addNode` returns the id and it was thrown away, so on a busy
     * canvas there was no way to tell WHICH card was new — the one thing the
     * gesture promised.
     */
    /*
     * The regression that selecting-what-you-made exposed: `buildPaletteCtx`
     * sets `ctx.node` to the single selected node, and the spawn used to treat
     * that as the PARENT. So the moment an add selected its own card, the next
     * add landed INSIDE it — one visible card and one a level down.
     */
    it('spawns at the level the player is looking at, never inside the selection', () => {
        renderHook(() => useCommandSources());

        getCommand('node.add.looper')!.run({} as never);
        const first = [...useGraphStore.getState().nodes.values()][0];
        // Exactly what buildPaletteCtx hands an action while one node is selected.
        getCommand('node.add.library')!.run({ node: first, selectedIds: [first.id], targetKinds: ['global', 'selection', 'node'] } as never);

        const roots = [...useGraphStore.getState().nodes.values()].filter((node) => node.parentId === null);
        expect(roots.map((n) => n.type).sort()).toEqual(['library', 'looper']);
    });

    it('selects the card it just made, and only that one', () => {
        renderHook(() => useCommandSources());

        getCommand('node.add.looper')!.run({} as never);
        getCommand('node.add.sampler')!.run({} as never);

        const nodes = [...useGraphStore.getState().nodes.values()];
        const newest = nodes.find((node) => node.type === 'sampler')!;
        expect([...useGraphStore.getState().selectedNodeIds]).toEqual([newest.id]);
    });
});
