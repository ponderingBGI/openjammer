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
import type { CardBox } from '../../utils/spawnPlacement';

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
    const panX = Math.floor(pan.x / CULL_BUCKET_PX) * CULL_BUCKET_PX;
    const panY = Math.floor(pan.y / CULL_BUCKET_PX) * CULL_BUCKET_PX;
    const zoomLo = Math.max(0.05, Math.floor(zoom * 10) / 10);
    const zoomHi = zoomLo + 0.1;
    const pad = CULL_OVERSCAN_PX + CULL_BUCKET_PX;
    const sxMin = -pad;
    const sxMax = Math.ceil(canvasRect.width / CULL_BUCKET_PX) * CULL_BUCKET_PX + pad;
    const syMin = -pad;
    const syMax = Math.ceil(Math.max(0, canvasRect.height - underDock) / CULL_BUCKET_PX) * CULL_BUCKET_PX + pad;

    const minX1 = (sxMin - panX) / zoomLo;
    const minX2 = (sxMin - panX) / zoomHi;
    const maxX1 = (sxMax - panX) / zoomLo;
    const maxX2 = (sxMax - panX) / zoomHi;
    const minY1 = (syMin - panY) / zoomLo;
    const minY2 = (syMin - panY) / zoomHi;
    const maxY1 = (syMax - panY) / zoomLo;
    const maxY2 = (syMax - panY) / zoomHi;

    return {
        minX: minX1 < minX2 ? minX1 : minX2,
        maxX: maxX1 > maxX2 ? maxX1 : maxX2,
        minY: minY1 < minY2 ? minY1 : minY2,
        maxY: maxY1 > maxY2 ? maxY1 : maxY2,
    };
}

/**
 * Filter a large patch's nodes down to those intersecting `bounds` plus `pinned`.
 * Returns `null` when culling is inactive (small patch or unmeasured viewport).
 */
export function cullCanvasNodes(
    nodes: ReadonlyMap<string, GraphNode>,
    bounds: WorldBounds | null,
    pinned: ReadonlySet<string>,
    boxes?: ReadonlyMap<string, CardBox>,
): GraphNode[] | null {
    if (!bounds || nodes.size <= CULL_NODE_THRESHOLD) return null;
    const { minX, maxX, minY, maxY } = bounds;
    const visible: GraphNode[] = [];
    for (const node of nodes.values()) {
        if (pinned.has(node.id)) {
            visible.push(node);
            continue;
        }
        const box = boxes?.get(node.id);
        const x = box ? box.x : node.position.x;
        const y = box ? box.y : node.position.y;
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
