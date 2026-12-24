/** Every card of the level in view: asked for, or because something that was just put on it is not seen. */

import { Spring } from '../../motion/spring';
import { canvasCovered, useCanvasStore } from '../../store/canvasStore';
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

/** What was off the screen comes this far in. */
const MARGIN = 24;

/** How far `from`..`to` goes to be between `low` and `high`, by the shortest way. */
const into = (from: number, to: number, low: number, high: number) => (from < low ? low + MARGIN - from : to > high ? high - MARGIN - to : 0);

/**
 * The keys walked to a control of `canvas`: when it is off the screen, or under
 * the dock, the canvas pans to its card. The browser brings it into sight too, by
 * scrolling the canvas itself, and only to the right and down: that is set back.
 */
export function showFocused(canvas: HTMLElement, control: Element): void {
    if (!control.matches(':focus-visible')) return;
    // The browser scrolls after this event, and before the next frame.
    requestAnimationFrame(() => {
        if (document.activeElement !== control) return;
        canvas.scrollTo({ left: 0, top: 0, behavior: 'instant' });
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
