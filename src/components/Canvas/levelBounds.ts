import { getNodeDimensions, useGraphStore, type NodeBounds } from '../../store/graphStore';
import { useCanvasNavigationStore } from '../../store/canvasNavigationStore';
import { useCanvasStore, wholeView } from '../../store/canvasStore';
import type { GraphNode } from '../../engine/types';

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
        if (!counts(node.position.y, height)) continue;
        left = Math.min(left, node.position.x);
        top = Math.min(top, node.position.y);
        right = Math.max(right, node.position.x + width);
        bottom = Math.max(bottom, node.position.y + height);
    }
    if (left === Infinity) return null;
    return { x: left, y: top, width: right - left, height: bottom - top, centerX: (left + right) / 2, centerY: (top + bottom) / 2 };
}

/** The zoom at which the whole level is in view. */
export function wholeZoom(): number {
    const bounds = levelBounds();
    return bounds ? wholeView(bounds, window.innerWidth, window.innerHeight).zoom : 1;
}

/** Put the whole level in view, between the controls at the top and the dock. */
export function fitLevel(): void {
    const bounds = levelBounds();
    if (bounds) useCanvasStore.getState().fitToNodes(bounds, window.innerWidth, window.innerHeight);
}
