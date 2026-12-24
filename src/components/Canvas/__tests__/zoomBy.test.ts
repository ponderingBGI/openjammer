/** How far out the canvas goes: as far as its song needs, whatever zooms it. */

import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { GraphNode } from '../../../engine/types';
import { useCanvasNavigationStore } from '../../../store/canvasNavigationStore';
import { setCanvasCovered, useCanvasStore } from '../../../store/canvasStore';
import { useGraphStore } from '../../../store/graphStore';
import { fitLevel, levelBounds, wholeZoom } from '../levelBounds';
import { zoomBy } from '../zoomBy';

const WINDOW = { width: 1512, height: 912 };
const cards = (...at: Array<[number, number]>) => useGraphStore.setState({ nodes: new Map(at.map(([x, y], n) => [`n${n}`, { id: `n${n}`, type: 'effect', category: 'effects', position: { x, y }, data: {}, ports: [], parentId: null } as unknown as GraphNode])) });
const zoom = () => useCanvasStore.getState().zoom;
const outAsFarAsItGoes = (times = 80) => { for (let turn = 0; turn < times; turn++) zoomBy(0.9); };
/** Every corner of the song on the screen, between what covers the canvas, so far from its edges. */
function seenWhole({ right = 0, bottom = 0 } = {}, edge = 0): boolean {
    const { x, y, width, height } = levelBounds()!;
    const { canvasToScreen } = useCanvasStore.getState();
    const [from, to] = [canvasToScreen({ x, y }), canvasToScreen({ x: x + width, y: y + height })];
    return from.x >= edge && from.y >= 56 + edge && to.x <= WINDOW.width - right - edge && to.y <= WINDOW.height - bottom - edge;
}

beforeEach(() => {
    vi.stubGlobal('innerWidth', WINDOW.width);
    vi.stubGlobal('innerHeight', WINDOW.height);
    useCanvasNavigationStore.setState({ currentViewNodeId: null });
    useCanvasStore.setState({ pan: { x: 0, y: 56 }, zoom: 1, canvasRect: { left: 0, top: 0, ...WINDOW } });
});
afterEach(() => {
    setCanvasCovered({ right: 0, bottom: 0 });
    vi.unstubAllGlobals();
});

it('shows a song of any size whole, also over the timeline and beside a panel', () => {
    for (const far of [[6020, 11620], [6720, 8500], [60000, 90000]] as Array<[number, number]>) {
        cards([0, 0], far, [300, 4000]);
        for (const covered of [{ right: 0, bottom: 0 }, { right: 0, bottom: 560 }, { right: 384, bottom: 560 }]) {
            setCanvasCovered(covered);
            fitLevel();
            // A tile's name at the edge is seen whole too.
            expect(seenWhole(covered, 27)).toBe(true);
        }
    }
});

it('goes out by hand further than the whole song, and stops there', () => {
    cards([0, 0], [6020, 11620]);
    outAsFarAsItGoes();
    expect(zoom()).toBeCloseTo(wholeZoom() * 0.4);
    expect(zoom()).toBeLessThan(0.05);
    // And comes back in with the first step.
    zoomBy(1.5);
    expect(zoom()).toBeCloseTo(wholeZoom() * 0.6);
});

it('goes out to a tenth with a few cards, or none', () => {
    cards([0, 0], [400, 0]);
    outAsFarAsItGoes();
    expect(zoom()).toBeCloseTo(0.1);
    cards();
    outAsFarAsItGoes();
    expect(zoom()).toBeCloseTo(0.1);
});

it('does not come nearer on the way out when what was far away is gone', () => {
    cards([0, 0], [60000, 90000]);
    fitLevel();
    const far = zoom();
    cards([0, 0], [400, 0]);
    zoomBy(0.9);
    expect(zoom()).toBe(far);
});

it('keeps the point under the hand where it is', () => {
    cards([0, 0], [6020, 11620]);
    const at = { x: 1200, y: 300 };
    const before = useCanvasStore.getState().screenToCanvas(at);
    zoomBy(0.2, at);
    const after = useCanvasStore.getState().screenToCanvas(at);
    expect(after.x).toBeCloseTo(before.x);
    expect(after.y).toBeCloseTo(before.y);
});
