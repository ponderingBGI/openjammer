import { getNodeDimensions, useGraphStore, type NodeBounds } from '../../store/graphStore';
import { useCanvasNavigationStore } from '../../store/canvasNavigationStore';
import { canvasCovered, fittedView, useCanvasStore } from '../../store/canvasStore';
import { Spring } from '../../motion/spring';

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

/** How long a card that was just made may take to be drawn, in frames. */
const DRAWN_WITHIN = 60;

/**
 * Make room for a card that came by itself: where it is out of sight, the view
 * glides out until the whole level is in it. A hand on the canvas wins.
 */
export function revealCard(id: string, frames = 0): void {
    const card = document.querySelector(`[data-canvas-node-root="${CSS.escape(id)}"]`)?.firstElementChild?.getBoundingClientRect();
    if (!card?.width) {
        if (frames < DRAWN_WITHIN) requestAnimationFrame(() => revealCard(id, frames + 1));
        return;
    }
    const { top, bottom } = canvasCovered();
    if (card.left >= 0 && card.right <= window.innerWidth && card.top >= top && card.bottom <= window.innerHeight - bottom) return;
    const from = { pan: useCanvasStore.getState().pan, zoom: useCanvasStore.getState().zoom };
    let last = from.pan;
    const glide = new Spring(0, {
        response: 0.6,
        rest: 0.002,
        onFrame: (part) => {
            // The card may still be growing into its device: where to go is asked anew on every frame.
            const bounds = levelBounds();
            if (!bounds || useCanvasStore.getState().pan !== last) {
                glide.stop();
                return;
            }
            const to = fittedView(bounds, window.innerWidth, window.innerHeight);
            const between = (a: number, b: number) => a + (b - a) * part;
            last = { x: between(from.pan.x, to.pan.x), y: between(from.pan.y, to.pan.y) };
            useCanvasStore.setState({ zoom: between(from.zoom, to.zoom), pan: last });
        },
    });
    glide.to(1);
}
