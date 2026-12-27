/**
 * Quantized viewport culling for large Canvas patches (1,000+ nodes & cables).
 *
 * Small patches (`<= CULL_NODE_THRESHOLD`) and unmeasured test viewports
 * (`canvasRect.width === 0`) are never culled. Large patches mount only the
 * cards and SVG cables intersecting the quantized world viewport (plus a 640px
 * screen-space overscan wider than `CardInSight`'s 260px margin), plus any
 * pinned (selected, open, connecting, or dragged) cards.
 */

import type { CablePoint } from '@openjammer/oj-ui';
import type { GraphNode, Position } from '../../engine/types';

/** Patches at or below this size mount every card and cable without culling. */
export const CULL_NODE_THRESHOLD = 120;
/** Screen-space pan quantization step: panning inside a bucket causes zero React re-renders. */
const CULL_BUCKET_PX = 256;
/** Screen-space overscan margin (> `CardInSight`'s 260px so cards are mounted before activation). */
const CULL_OVERSCAN_PX = 640;
/** Conservative fallback card size before DOM measurement (matches `cardsInSight.tsx` `LARGE`). */
const DEFAULT_CARD_SIZE = 640;
/** Extra vertical margin for catenary cable sag (`cableHang`). */
const CABLE_SAG_MARGIN = 220;

export interface WorldBounds {
    readonly minX: number;
    readonly maxX: number;
    readonly minY: number;
    readonly maxY: number;
}

/**
 * Quantized world-space bounding box strictly containing the screen viewport
 * plus overscan across the entire pan/zoom bucket. Returns `null` when the
 * viewport has not been measured yet.
 */
export function visibleCanvasBounds(
    pan: Position,
    zoom: number,
    canvasRect: { width: number; height: number },
    underDock: number,
): WorldBounds | null {
    if (!canvasRect.width || !canvasRect.height || !(zoom > 0)) return null;
    const zoomLo = 2 ** Math.floor(Math.log2(zoom));
    const worldStep = CULL_BUCKET_PX / zoomLo;
    const visH = Math.max(0, canvasRect.height - underDock);
    // Quantize in world-space around viewport center so zooming around a pointer stays in one bucket across an entire octave.
    const cx = (canvasRect.width * 0.5 - pan.x) / zoom;
    const cy = (visH * 0.5 - pan.y) / zoom;
    const qcx = Math.round(cx / worldStep) * worldStep;
    const qcy = Math.round(cy / worldStep) * worldStep;
    const halfW = (canvasRect.width * 0.5 + CULL_OVERSCAN_PX) / zoomLo + worldStep;
    const halfH = (visH * 0.5 + CULL_OVERSCAN_PX) / zoomLo + worldStep;

    return {
        minX: qcx - halfW,
        maxX: qcx + halfW,
        minY: qcy - halfH,
        maxY: qcy + halfH,
    };
}

/** Always-open group boundary panels can grow arbitrarily tall and are at most two per level. */
const ALWAYS_MOUNTED_TYPES: ReadonlySet<string> = new Set(['input-panel', 'output-panel']);

/**
 * Filter a large patch's nodes down to those intersecting `bounds` plus `pinned`.
 * Returns `null` when culling is inactive (small patch or unmeasured viewport).
 */
export function cullCanvasNodes(
    nodes: ReadonlyMap<string, GraphNode>,
    bounds: WorldBounds | null,
    pinned: ReadonlySet<string>,
    boxes?: ReadonlyMap<string, { readonly width: number; readonly height: number }>,
): GraphNode[] | null {
    if (!bounds || nodes.size <= CULL_NODE_THRESHOLD) return null;
    const { minX, maxX, minY, maxY } = bounds;
    const visible: GraphNode[] = [];
    for (const node of nodes.values()) {
        if (pinned.has(node.id) || ALWAYS_MOUNTED_TYPES.has(node.type)) {
            visible.push(node);
            continue;
        }
        const box = boxes?.get(node.id);
        const x = node.position.x;
        const y = node.position.y;
        const w = box && box.width > DEFAULT_CARD_SIZE ? box.width : DEFAULT_CARD_SIZE;
        const h = box && box.height > DEFAULT_CARD_SIZE ? box.height : DEFAULT_CARD_SIZE;
        if (x <= maxX && x + w >= minX && y <= maxY && y + h >= minY) {
            visible.push(node);
        }
    }
    return visible;
}

/** Whether any segment or sag of a cable could intersect `bounds`. */
export function cableIntersectsBounds(
    ends: readonly { start: Position; end: Position }[],
    way: readonly CablePoint[] | undefined,
    bounds: WorldBounds,
): boolean {
    let loX = Infinity;
    let hiX = -Infinity;
    let loY = Infinity;
    let hiY = -Infinity;
    for (let i = 0; i < ends.length; i++) {
        const { start, end } = ends[i]!;
        if (start.x < loX) loX = start.x;
        if (start.x > hiX) hiX = start.x;
        if (start.y < loY) loY = start.y;
        if (start.y > hiY) hiY = start.y;
        if (end.x < loX) loX = end.x;
        if (end.x > hiX) hiX = end.x;
        if (end.y < loY) loY = end.y;
        if (end.y > hiY) hiY = end.y;
    }
    if (way) {
        for (let i = 0; i < way.length; i++) {
            const pt = way[i]!;
            if (pt.x < loX) loX = pt.x;
            if (pt.x > hiX) hiX = pt.x;
            if (pt.y < loY) loY = pt.y;
            if (pt.y > hiY) hiY = pt.y;
        }
    }
    if (loX === Infinity) return false;
    return loX <= bounds.maxX && hiX >= bounds.minX && loY <= bounds.maxY && hiY + CABLE_SAG_MARGIN >= bounds.minY;
}
