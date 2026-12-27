import { getNodeDimensions, useGraphStore, type NodeBounds } from '../../store/graphStore';
import { useCanvasNavigationStore } from '../../store/canvasNavigationStore';
import { useCanvasStore, wholeView } from '../../store/canvasStore';
import type { GraphNode } from '../../engine/types';
import { goesAside } from './stepAside';

/** Tells the size any card is drawn at, or would be. The cards are found once: to look for each by itself is slow with many. */
export function drawnSizes(): (node: GraphNode) => { width: number; height: number } {
    const roots = new Map([...document.querySelectorAll<HTMLElement>('[data-canvas-node-root]')].map((root) => [root.dataset.canvasNodeRoot, root]));
    return (node) => {
        const root = roots.get(node.id);
        const drawn = (root?.firstElementChild ?? root) as HTMLElement | undefined;
        const guess = getNodeDimensions(node);
        return { width: drawn?.offsetWidth || guess.width, height: drawn?.offsetHeight || guess.height };
    };
}

/** Where a card is seen, or will be when it is there: one that stepped aside is not where it was put. */
export function seenAt({ id, position }: GraphNode): { x: number; y: number } {
    const aside = goesAside(id);
    return { x: position.x + aside.x, y: position.y + aside.y };
}

/** The box around the cards of the level in view, or those of them that count, by the size they are drawn at, or would be. */
export function levelBounds(counts: (y: number, height: number) => boolean = () => true): NodeBounds | null {
    const level = useCanvasNavigationStore.getState().currentViewNodeId;
    const sizeOf = drawnSizes();
    let left = Infinity;
    let top = Infinity;
    let right = -Infinity;
    let bottom = -Infinity;
    for (const node of useGraphStore.getState().nodes.values()) {
        if ((node.parentId ?? null) !== level) continue;
        const { width, height } = sizeOf(node);
        const { x, y } = seenAt(node);
        if (!counts(y, height)) continue;
        left = Math.min(left, x);
        top = Math.min(top, y);
        right = Math.max(right, x + width);
        bottom = Math.max(bottom, y + height);
    }
    if (left === Infinity) return null;
    return { x: left, y: top, width: right - left, height: bottom - top, centerX: (left + right) / 2, centerY: (top + bottom) / 2 };
}

let cachedWholeZoom: {
    nodes: ReturnType<typeof useGraphStore.getState>['nodes'];
    level: string | null;
    width: number;
    height: number;
    at: number;
    zoom: number;
} | null = null;

/** The zoom at which the whole level is in view. */
export function wholeZoom(): number {
    const nodes = useGraphStore.getState().nodes;
    const level = useCanvasNavigationStore.getState().currentViewNodeId;
    const width = window.innerWidth;
    const height = window.innerHeight;
    const now = performance.now();
    if (
        cachedWholeZoom &&
        cachedWholeZoom.nodes === nodes &&
        cachedWholeZoom.level === level &&
        cachedWholeZoom.width === width &&
        cachedWholeZoom.height === height &&
        now - cachedWholeZoom.at < 150
    ) {
        return cachedWholeZoom.zoom;
    }
    const bounds = levelBounds();
    const zoom = bounds ? wholeView(bounds, width, height).zoom : 1;
    cachedWholeZoom = { nodes, level, width, height, at: now, zoom };
    return zoom;
}

/** Put the whole level in view, between the controls at the top and the dock. */
export function fitLevel(): void {
    cachedWholeZoom = null;
    const bounds = levelBounds();
    if (bounds) useCanvasStore.getState().fitToNodes(bounds, window.innerWidth, window.innerHeight);
}
