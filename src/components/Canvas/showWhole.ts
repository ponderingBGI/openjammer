/** Every card of the level in view: asked for, or because something that was just put on it is not seen. */

import { Spring } from '../../motion/spring';
import { canvasCovered, useCanvasStore } from '../../store/canvasStore';
import { canvasInSight } from '../../utils/canvasInSight';
import { between } from './camera';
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
    const before = useCanvasStore.getState();
    fitLevel();
    const whole = useCanvasStore.getState();
    const [from, to] = [before, whole].map(({ pan, zoom }) => ({ ...pan, k: zoom }));
    let mine = before.pan;
    const draw = (part: number) => {
        // A hand that moves the canvas meanwhile has it.
        if (useCanvasStore.getState().pan !== mine) return spring.stop();
        const { x, y, k } = part === 1 ? to! : between(from!, to!, part);
        useCanvasStore.setState({ pan: (mine = { x, y }), zoom: k });
    };
    const spring = new Spring(0, { response: 0.5, rest: 0.001, onFrame: draw });
    useCanvasStore.setState({ pan: before.pan, zoom: before.zoom });
    spring.to(1);
}

/** What was off the screen comes this far in. */
const MARGIN = 24;

/** How far `from`..`to` goes to be between `low` and `high`, by the shortest way. */
const into = (from: number, to: number, low: number, high: number) => (from < low ? low + MARGIN - from : to > high ? high - MARGIN - to : 0);

/**
 * The keys walked to a control of `canvas`: when it is off the screen, or under
 * the dock, the canvas pans to its card. The browser itself does not: the canvas
 * is clipped, so no focus can scroll it out from under the hand.
 */
export function showFocused(canvas: HTMLElement, control: Element): void {
    if (!control.matches(':focus-visible')) return;
    // A field that opens has the focus before it has its place.
    requestAnimationFrame(() => {
        if (document.activeElement !== control) return;
        const box = canvas.getBoundingClientRect();
        const covered = canvasCovered();
        const [top, bottom] = [box.top + covered.top, box.bottom - covered.bottom];
        const goes = (one: Element) => {
            const { left, right, top: from, bottom: to } = one.getBoundingClientRect();
            return { x: into(left, right, box.left, box.right), y: into(from, to, top, bottom), fits: right - left + 2 * MARGIN <= box.width && to - from + 2 * MARGIN <= bottom - top };
        };
        const { x, y } = goes(control);
        if (!x && !y) return;
        const card = control.closest('.oj-node');
        const whole = card && goes(card);
        useCanvasStore.getState().panBy(whole?.fits ? { x: whole.x, y: whole.y } : { x, y });
    });
}
