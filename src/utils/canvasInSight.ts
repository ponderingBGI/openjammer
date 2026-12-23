import { useCanvasStore } from '../store/canvasStore';
import { useGraphStore } from '../store/graphStore';
import { measureRenderedCards, type SpawnBounds } from './spawnPlacement';

/** The size every card on the canvas is really drawn at, in canvas units, by node id. */
export function cardsOnScreen() {
    return measureRenderedCards(useCanvasStore.getState().zoom, (id) => useGraphStore.getState().nodes.get(id)?.type);
}

/**
 * The part of the canvas the person sees, in canvas units. The canvas's own
 * box can reach past the window, so the two are cut with each other. Nothing
 * before the canvas has been measured.
 */
export function canvasInSight(): SpawnBounds | undefined {
    const { canvasRect: rect, screenToCanvas } = useCanvasStore.getState();
    if (!rect.width || !rect.height) return undefined;
    const from = { x: Math.max(rect.left, 0), y: Math.max(rect.top, 0) };
    const to = { x: Math.min(rect.left + rect.width, window.innerWidth), y: Math.min(rect.top + rect.height, window.innerHeight) };
    if (to.x <= from.x || to.y <= from.y) return undefined;
    const start = screenToCanvas(from);
    const end = screenToCanvas(to);
    return { left: start.x, top: start.y, right: end.x, bottom: end.y };
}
