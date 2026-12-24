import { PANEL_IN, PANEL_OUT } from '../core/coreGroups';
import { useCanvasNavigationStore } from '../store/canvasNavigationStore';
import { canvasCovered, useCanvasStore } from '../store/canvasStore';
import { getNodeDimensions, useGraphStore } from '../store/graphStore';
import type { EditPlace } from '../ai/ask/patchText';
import type { Position } from '../engine/types';
import { freePlace, measureRenderedCards, type CardBox, type CardSize, type SpawnBounds } from './spawnPlacement';

/** The size every card on the canvas is really drawn at, in canvas units, by node id. */
export function cardsOnScreen(): Map<string, CardSize> {
    return measureRenderedCards(useCanvasStore.getState().zoom);
}

/**
 * The part of the canvas the person sees, in canvas units: what of it is in
 * the window, between the controls at the top and the dock, beside the open
 * library. Nothing before the canvas has been measured.
 */
export function canvasInSight(): SpawnBounds | undefined {
    const { canvasRect: rect, screenToCanvas } = useCanvasStore.getState();
    if (!rect.width || !rect.height) return undefined;
    const covered = canvasCovered();
    const from = { x: Math.max(rect.left, 0), y: Math.max(rect.top, 0) + covered.top };
    const to = { x: Math.min(rect.left + rect.width, window.innerWidth) - covered.right, y: Math.min(rect.top + rect.height, window.innerHeight) - covered.bottom };
    if (to.x <= from.x || to.y <= from.y) return undefined;
    const start = screenToCanvas(from);
    const end = screenToCanvas(to);
    return { left: start.x, top: start.y, right: end.x, bottom: end.y };
}

/** What the pebble and a slip above it take of the corner, on the screen. */
const CORNER = { width: 240, height: 110 };

/** The corner where the pebble rests: a card under it could not be used. */
export function pebbleCorner(view: SpawnBounds | undefined): CardBox[] {
    const zoom = useCanvasStore.getState().zoom || 1;
    return view ? [{ x: view.left, y: view.bottom - CORNER.height / zoom, width: CORNER.width / zoom, height: CORNER.height / zoom }] : [];
}

/** Every card of a level of the canvas, where it stands, by node id. */
export function cardsAt(level: string | null): Map<string, CardBox> {
    const sizes = cardsOnScreen();
    return new Map([...useGraphStore.getState().nodes.values()]
        .filter((node) => (node.parentId ?? null) === level)
        .map((node) => [node.id, { ...node.position, ...(sizes.get(node.id) ?? getNodeDimensions(node)) }]));
}

/**
 * Where a new card of this size goes on a level of the canvas: where the
 * person points, else in the middle of what they see, or the nearest place
 * from there that is free.
 */
export function placeInSight(size: CardSize, level: string | null, at?: Position): Position {
    const view = canvasInSight();
    const middle = view ? { x: (view.left + view.right - size.width) / 2, y: (view.top + view.bottom - size.height) / 2 } : { x: 200, y: 200 };
    return freePlace(at ?? middle, size, [...cardsAt(level).values(), ...pebbleCorner(view)], view);
}

/** The canvas as it is now, at the top or inside a group, for what an edit adds to a level to find its place on ({@link planEdit}). */
export function placesOnCanvas(at?: Position, level: string | null = null): EditPlace {
    const { nodes } = useGraphStore.getState();
    const sizes = cardsOnScreen();
    const prefix = level === null ? '' : `${level}/`;
    const panels = level === null ? [] : [PANEL_IN, PANEL_OUT].flatMap((id) => {
        const panel = nodes.get(prefix + id);
        return panel ? [{ ...panel.position, ...(sizes.get(panel.id) ?? getNodeDimensions(panel)) }] : [];
    });
    // What they see is of the level they are at.
    const view = level === useCanvasNavigationStore.getState().currentViewNodeId ? canvasInSight() : undefined;
    const zoom = useCanvasStore.getState().zoom || 1;
    const lifeSize = view && { width: (view.right - view.left) * zoom, height: (view.bottom - view.top) * zoom };
    return { at, lifeSize, placeOf: (id) => nodes.get(prefix + id)?.position, sizeOf: (id) => sizes.get(prefix + id), view, kept: [...pebbleCorner(view), ...panels] };
}
