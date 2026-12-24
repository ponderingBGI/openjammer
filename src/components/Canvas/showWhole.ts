/** Every card of the level in view: asked for, or because something that was just put on it is not seen. */

import { Spring } from '../../motion/spring';
import { useCanvasStore } from '../../store/canvasStore';
import { canvasInSight } from '../../utils/canvasInSight';
import { fitLevel, levelBounds } from './levelBounds';

export function showWhole(): void {
    const bounds = levelBounds();
    const seen = canvasInSight();
    if (!bounds || !seen) return;
    if (bounds.x >= seen.left && bounds.y >= seen.top && bounds.x + bounds.width <= seen.right && bounds.y + bounds.height <= seen.bottom) return;
    showAll();
}

/** Glide to where every card is seen, from wherever the canvas was left. With no card, to where it began. */
export function showAll(): void {
    if (!levelBounds()) return useCanvasStore.getState().resetView();
    const { pan: from, zoom } = useCanvasStore.getState();
    fitLevel();
    const { pan: to, zoom: whole } = useCanvasStore.getState();
    let mine = from;
    const draw = (part: number) => {
        // A hand that moves the canvas meanwhile has it.
        if (useCanvasStore.getState().pan !== mine) return spring.stop();
        mine = { x: from.x + (to.x - from.x) * part, y: from.y + (to.y - from.y) * part };
        useCanvasStore.setState({ pan: mine, zoom: zoom + (whole - zoom) * part });
    };
    const spring = new Spring(0, { response: 0.5, rest: 0.001, onFrame: draw });
    useCanvasStore.setState({ pan: from, zoom });
    spring.to(1);
}
