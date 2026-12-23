/**
 * What was made out of sight comes into it: the canvas steps back until it
 * shows that too, beside all that was in view already, so nothing the person
 * works on goes away. What is too wide for that is shown as far as it can be
 * read. It never comes closer, and never moves under a hand.
 */

import { Spring } from '../motion/spring';
import { useCanvasStore } from '../store/canvasStore';
import { useGraphStore } from '../store/graphStore';
import { canvasInSight, cardsOnScreen } from './canvasInSight';
import type { CardBox } from './spawnPlacement';

/** Room to the edge, and how far it steps back at most: past that nothing could be read. */
const EDGE = 24;
const LEAST_ZOOM = 0.4;

let last: Spring | null = null;

export function stepBackFor(made: CardBox): void {
    last?.stop();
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
    const [wide, high] = [view.right - view.left, view.bottom - view.top];
    const larger = Math.min(canvas.zoom / LEAST_ZOOM, Math.max((wanted.right - wanted.left) / wide, (wanted.bottom - wanted.top) / high));
    if (larger <= 1) return;
    // Room to spare goes to both sides, so what is in sight stays in the middle.
    const spare = { x: wide * larger - (wanted.right - wanted.left), y: high * larger - (wanted.bottom - wanted.top) };
    const to = {
        x: spare.x > 0 ? wanted.left - spare.x / 2 : Math.max(wanted.left, view.right - wide * larger),
        y: spare.y > 0 ? wanted.top - spare.y / 2 : Math.max(wanted.top, view.bottom - high * larger),
    };
    // Too far away to be seen from there either: then nothing moves.
    const seen = (at: number, size: number, from: number, room: number) => Math.min(at + size, from + room) - Math.max(at, from) > size / 2;
    if (!seen(made.x, made.width, to.x, wide * larger) || !seen(made.y, made.height, to.y, high * larger)) return;

    // The corner in sight, on the screen: it stays where it is, and the canvas moves under it.
    const corner = canvas.canvasToScreen({ x: view.left, y: view.top });
    let set = canvas;
    const show = (t: number) => {
        const now = useCanvasStore.getState();
        // The person took the canvas themselves.
        if (now.pan !== set.pan || now.zoom !== set.zoom) return false;
        const zoom = canvas.zoom / (1 + (larger - 1) * t);
        const at = { x: view.left + (to.x - view.left) * t, y: view.top + (to.y - view.top) * t };
        now.setZoom(zoom);
        now.setPan({ x: corner.x - now.canvasRect.left - at.x * zoom, y: corner.y - now.canvasRect.top - at.y * zoom });
        set = useCanvasStore.getState();
        return true;
    };
    // In thousandths, so that coming to rest is too small to see.
    const spring = new Spring(0, { response: 0.8, onFrame: (value) => !show(value / 1000) && spring.stop() });
    last = spring;
    spring.to(1000);
}

/** How long a card that was just made may take to be drawn, in frames. */
const DRAWN_WITHIN = 60;

/** The same for cards that just came, or moved for one that did, once they are drawn. */
export function stepBackForCards(ids: readonly string[], frames = 0): void {
    const drawn = cardsOnScreen();
    const boxes = ids.flatMap((id) => {
        const size = drawn.get(id);
        const at = useGraphStore.getState().nodes.get(id)?.position;
        return size && at ? { ...at, ...size } : [];
    });
    if (boxes.length < ids.length && frames < DRAWN_WITHIN) {
        requestAnimationFrame(() => stepBackForCards(ids, frames + 1));
        return;
    }
    if (!boxes.length) return;
    const [x, y] = [Math.min(...boxes.map((box) => box.x)), Math.min(...boxes.map((box) => box.y))];
    stepBackFor({ x, y, width: Math.max(...boxes.map((box) => box.x + box.width)) - x, height: Math.max(...boxes.map((box) => box.y + box.height)) - y });
}
