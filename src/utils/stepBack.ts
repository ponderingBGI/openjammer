/**
 * What was made out of sight comes into it: the canvas steps back until it
 * shows that too, beside all that was in view already, so nothing the person
 * works on goes away. It never comes closer, and never moves under a hand.
 */

import { everyFrame, prefersStill, Spring } from '../components/Ask/spring';
import { useCanvasStore } from '../store/canvasStore';
import { canvasInSight } from './canvasInSight';
import type { CardBox } from './spawnPlacement';

/** Room to the edge, and how far it steps back at most: past that nothing could be read. */
const EDGE = 24;
const LEAST_ZOOM = 0.4;

let stop: (() => void) | null = null;

export function stepBackFor(made: CardBox): void {
    stop?.();
    const canvas = useCanvasStore.getState();
    const view = canvasInSight();
    if (!view || canvas.isDragging || canvas.isPanning || canvas.isConnecting) return;
    const edge = EDGE / canvas.zoom;
    const wanted = {
        left: Math.min(view.left, made.x - edge),
        top: Math.min(view.top, made.y - edge),
        right: Math.max(view.right, made.x + made.width + edge),
        bottom: Math.max(view.bottom, made.y + made.height + edge),
    };
    const wide = view.right - view.left;
    const larger = Math.max((wanted.right - wanted.left) / wide, (wanted.bottom - wanted.top) / (view.bottom - view.top));
    if (larger <= 1 || canvas.zoom / larger < LEAST_ZOOM) return;

    // The corner in sight, on the screen: it stays where it is, and the canvas moves under it.
    const corner = canvas.canvasToScreen({ x: view.left, y: view.top });
    let set = canvas;
    const show = (t: number) => {
        const now = useCanvasStore.getState();
        // The person took the canvas themselves.
        if (now.pan !== set.pan || now.zoom !== set.zoom) return false;
        const zoom = canvas.zoom / (1 + (larger - 1) * t);
        const at = { x: view.left + (wanted.left - view.left) * t, y: view.top + (wanted.top - view.top) * t };
        now.setZoom(zoom);
        now.setPan({ x: corner.x - now.canvasRect.left - at.x * zoom, y: corner.y - now.canvasRect.top - at.y * zoom });
        set = useCanvasStore.getState();
        return true;
    };
    if (prefersStill()) {
        show(1);
        return;
    }
    // In thousandths, so that coming to rest is too small to see.
    const spring = new Spring(0);
    spring.goal = 1000;
    spring.feel = { pull: 60, drag: 15.5 };
    stop = everyFrame((seconds) => {
        const rests = spring.step(seconds);
        return !show(spring.value / 1000) || rests;
    });
}
