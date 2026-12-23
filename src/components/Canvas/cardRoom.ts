/**
 * Room for a card that is being opened. As it grows past the edge of what can
 * be seen, the canvas slides along with it, and slides back as it closes.
 */

import { canvasCovered, useCanvasStore } from '../../store/canvasStore';
import { prefersReducedMotion } from '../../motion/spring';

/** As long as a card takes to unfold (`--motion-unfold`), and a frame or two. */
const UNFOLDING_MS = 320;
const CLEAR = 16;

/** How far the canvas has slid for the card that is open, and where that left it. */
let given = 0;
let left = 0;
let frame = 0;

function slide(card: HTMLElement | null): void {
    if (!card) return;
    const covered = canvasCovered();
    const box = card.getBoundingClientRect();
    const { top, height } = useCanvasStore.getState().canvasRect;
    const over = box.bottom + given - (top + height - covered.bottom - CLEAR);
    const spare = box.top + given - (top + covered.top);
    slideTo(Math.max(0, Math.min(over, spare)));
}

function slideTo(wanted: number): void {
    if (wanted === given) return;
    useCanvasStore.getState().panBy({ x: 0, y: given - wanted });
    given = wanted;
    left = useCanvasStore.getState().pan.y;
}

/** Follow this card while it opens; with none, give the room back as the last one closes. */
export function makeRoomFor(nodeId: string | null): void {
    cancelAnimationFrame(frame);
    const start = performance.now();
    const until = start + (prefersReducedMotion() ? 0 : UNFOLDING_MS);
    const from = given;
    const step = (now: number) => {
        // A hand has moved the canvas since: it stays where it was put.
        if (given !== 0 && Math.abs(useCanvasStore.getState().pan.y - left) > 0.5) given = 0;
        if (nodeId) slide(document.querySelector<HTMLElement>(`[data-canvas-node-root="${CSS.escape(nodeId)}"] > *`));
        else slideTo(now >= until ? 0 : given && from * (1 - (now - start) / (until - start)) ** 3);
        if (now < until) frame = requestAnimationFrame(step);
    };
    frame = requestAnimationFrame(step);
}
