/**
 * What was made out of sight comes into it: the canvas moves, and steps back
 * where that is not enough, until it shows that too beside the cards that were
 * in view already, so nothing the person works on goes away. Empty canvas may.
 * Where not all of them fit any more, what was made goes before them, as long
 * as they still fill a third of the view. What is too wide for that is shown as far
 * as it can be read. It never comes closer, and never moves under a hand.
 */

import { makingRoom } from '../components/Canvas/cardRoom';
import { Spring } from '../motion/spring';
import { useCanvasStore } from '../store/canvasStore';
import { useCanvasNavigationStore } from '../store/canvasNavigationStore';
import { useGraphStore } from '../store/graphStore';
import { canvasInSight, cardsAt, cardsOnScreen } from './canvasInSight';
import type { CardBox, CardSize, SpawnBounds } from './spawnPlacement';

/** Room to the edge, and how far it steps back at most: past that nothing could be read. */
const EDGE = 24;
const LEAST_ZOOM = 0.4;

let last: Spring | null = null;

/** What of the canvas in sight has cards on it, with some room around; nothing at all where there are none. */
function cardsInView(view: SpawnBounds, edge: number): SpawnBounds {
    const box = { left: Infinity, top: Infinity, right: -Infinity, bottom: -Infinity };
    for (const card of cardsAt(useCanvasNavigationStore.getState().currentViewNodeId).values()) {
        const [right, bottom] = [card.x + card.width, card.y + card.height];
        if (card.x >= view.right || right <= view.left || card.y >= view.bottom || bottom <= view.top) continue;
        box.left = Math.min(box.left, Math.max(view.left, card.x - edge));
        box.top = Math.min(box.top, Math.max(view.top, card.y - edge));
        box.right = Math.max(box.right, Math.min(view.right, right + edge));
        box.bottom = Math.max(box.bottom, Math.min(view.bottom, bottom + edge));
    }
    return box;
}

export function stepBackFor(made: CardBox): void {
    // A card that is just opening or closing moves the canvas a little by itself, and is no hand: this comes after it.
    if (makingRoom()) {
        requestAnimationFrame(() => stepBackFor(made));
        return;
    }
    last?.stop();
    const canvas = useCanvasStore.getState();
    const view = canvasInSight();
    if (!view || canvas.isDragging || canvas.isPanning || canvas.isConnecting) return;
    const edge = EDGE / canvas.zoom;
    const kept = cardsInView(view, edge);
    const wanted = {
        left: Math.min(kept.left, made.x - edge),
        top: Math.min(kept.top, made.y - edge),
        right: Math.max(kept.right, made.x + made.width + edge),
        bottom: Math.max(kept.bottom, made.y + made.height + edge),
    };
    if (wanted.left >= view.left && wanted.top >= view.top && wanted.right <= view.right && wanted.bottom <= view.bottom) return;
    const [wide, high] = [view.right - view.left, view.bottom - view.top];
    const larger = Math.max(1, Math.min(canvas.zoom / LEAST_ZOOM, Math.max((wanted.right - wanted.left) / wide, (wanted.bottom - wanted.top) / high)));
    // As near to where it is as shows all that is wanted, and in the middle once it steps back.
    const start = (from: number, size: number, least: number, most: number, [stays, stayTo]: readonly [number, number], [at, to]: readonly [number, number]) => {
        if (most - least > size + 0.01) {
            const stay = Math.max(least, stayTo - size);
            const shown = Math.min(at, Math.max(stay, to - size));
            const theirs = Math.min(stayTo, shown + size) - Math.max(stays, shown);
            return to - at <= size && theirs >= size / 3 ? shown : stay;
        }
        return larger > 1 ? (least + most - size) / 2 : Math.min(least, Math.max(from, most - size));
    };
    const to = {
        x: start(view.left, wide * larger, wanted.left, wanted.right, [kept.left, kept.right], [made.x - edge, made.x + made.width + edge]),
        y: start(view.top, high * larger, wanted.top, wanted.bottom, [kept.top, kept.bottom], [made.y - edge, made.y + made.height + edge]),
    };
    // Too far away to be seen from there either: then nothing moves. Of what is larger than the screen, a third of the screen is enough.
    const seen = (at: number, size: number, from: number, room: number) => Math.min(at + size, from + room) - Math.max(at, from) > Math.min(size / 2, room / 3);
    if (!seen(made.x, made.width, to.x, wide * larger) || !seen(made.y, made.height, to.y, high * larger)) return;

    // The corner in sight, on the screen: it stays where it is, and the canvas moves under it.
    const corner = canvas.canvasToScreen({ x: view.left, y: view.top });
    let set = canvas;
    const show = (t: number) => {
        const now = useCanvasStore.getState();
        if (now.pan !== set.pan || now.zoom !== set.zoom) {
            // A card opened on the way there: it goes on from where that ends. Else the person took the canvas themselves.
            if (makingRoom()) stepBackFor(made);
            return false;
        }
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

/** The same for cards that just came, or moved for one that did, once they are drawn. `grows` has how large one gets that is not all drawn at first. */
export function stepBackForCards(ids: readonly string[], grows: ReadonlyMap<string, CardSize> = new Map(), frames = 0): void {
    const drawn = cardsOnScreen();
    const boxes = ids.flatMap((id) => {
        const size = drawn.get(id);
        const at = useGraphStore.getState().nodes.get(id)?.position;
        const whole = grows.get(id);
        return size && at ? { ...at, width: Math.max(size.width, whole?.width ?? 0), height: Math.max(size.height, whole?.height ?? 0) } : [];
    });
    if (boxes.length < ids.length && frames < DRAWN_WITHIN) {
        requestAnimationFrame(() => stepBackForCards(ids, grows, frames + 1));
        return;
    }
    if (!boxes.length) return;
    const [x, y] = [Math.min(...boxes.map((box) => box.x)), Math.min(...boxes.map((box) => box.y))];
    stepBackFor({ x, y, width: Math.max(...boxes.map((box) => box.x + box.width)) - x, height: Math.max(...boxes.map((box) => box.y + box.height)) - y });
}
