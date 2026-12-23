import { getNodeDimensions, useGraphStore, type NodeBounds } from '../../store/graphStore';
import { useCanvasNavigationStore } from '../../store/canvasNavigationStore';
import { useCanvasStore } from '../../store/canvasStore';

/** The box around the cards of the level in view, by their size on screen where they are drawn. */
export function levelBounds(): NodeBounds | null {
    const level = useCanvasNavigationStore.getState().currentViewNodeId;
    const { zoom } = useCanvasStore.getState();
    let left = Infinity;
    let top = Infinity;
    let right = -Infinity;
    let bottom = -Infinity;
    for (const node of useGraphStore.getState().nodes.values()) {
        if ((node.parentId ?? null) !== level) continue;
        const root = document.querySelector(`[data-canvas-node-root="${CSS.escape(node.id)}"]`);
        const drawn = (root?.firstElementChild ?? root)?.getBoundingClientRect();
        const guess = getNodeDimensions(node);
        left = Math.min(left, node.position.x);
        top = Math.min(top, node.position.y);
        right = Math.max(right, node.position.x + (drawn?.width ? drawn.width / zoom : guess.width));
        bottom = Math.max(bottom, node.position.y + (drawn?.height ? drawn.height / zoom : guess.height));
    }
    if (left === Infinity) return null;
    return { x: left, y: top, width: right - left, height: bottom - top, centerX: (left + right) / 2, centerY: (top + bottom) / 2 };
}

/** Put the whole level in view, between the controls at the top and the dock. */
export function fitLevel(): void {
    const bounds = levelBounds();
    if (bounds) useCanvasStore.getState().fitToNodes(bounds, window.innerWidth, window.innerHeight);
}
