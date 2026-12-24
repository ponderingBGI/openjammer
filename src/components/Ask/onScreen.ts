import type { RefObject } from 'react';
import { canvasCovered, useCanvasStore } from '../../store/canvasStore';
import type { Box } from './useMorph';

/** The canvas on the screen, with what lies over it. */
export function wholeCanvas(rect = useCanvasStore.getState().canvasRect): Box {
    const x = Math.max(0, rect.left);
    const y = Math.max(0, rect.top);
    const width = Math.min(rect.left + rect.width, window.innerWidth) - x;
    const height = Math.min(rect.top + rect.height, window.innerHeight) - y;
    return width > 0 && height > 0 ? { x, y, width, height } : { x: 0, y: 0, width: window.innerWidth, height: window.innerHeight };
}

/** The part of it that is free: between the controls at the top and the dock. */
export function canvasBox(): Box {
    const { x, y, width, height } = wholeCanvas();
    const { top, bottom } = canvasCovered();
    return { x, y: y + top, width, height: Math.max(0, height - top - bottom) };
}

/** Whether a place on the screen is on the canvas, and not on the dock over it. */
export function onCanvas({ x, y }: { x: number; y: number }): boolean {
    const whole = wholeCanvas();
    if (x < whole.x || x > whole.x + whole.width || y < whole.y || y > whole.y + whole.height) return false;
    return !onDock({ x, y });
}

/** Whether a place on the screen is on the dock. */
export const onDock = ({ x, y }: { x: number; y: number }): boolean =>
    Boolean(document.elementFromPoint(x, y)?.closest('.oj-dock-edge, [data-surface-root]:not([data-surface-root="canvas"])'));

/** As in `Ask.css`. */
const PEBBLE = 46;
const FROM_EDGE = { x: 20, y: 12 };

/** Where the pebble rests, over a dock that is not there: it rides on the dock (`.ask-corner`). */
export function pebbleBox(canvas: Box): Box {
    return { x: canvas.x + FROM_EDGE.x, y: canvas.y + canvas.height - PEBBLE - FROM_EDGE.y, width: PEBBLE, height: PEBBLE };
}

/** Where a node is drawn now. Some faces stand in a root that has no box of its own. */
export function nodeOnScreen(id: string): DOMRect | null {
    const root = document.querySelector(`[data-canvas-node-root="${CSS.escape(id)}"]`);
    const box = root?.getBoundingClientRect();
    return (box?.width ? box : root?.firstElementChild?.getBoundingClientRect()) ?? null;
}

/** Where the cards of all other nodes are drawn now. */
export function cardsOnScreen(but: string): DOMRect[] {
    const ids = [...document.querySelectorAll<HTMLElement>('[data-canvas-node-root]')].map((root) => root.dataset.canvasNodeRoot!);
    return ids.flatMap((id) => (id === but ? [] : (nodeOnScreen(id) ?? [])));
}

/** Where the light of an ask starts: the middle of its string. */
export function middleOf(elements: RefObject<Map<number, HTMLElement>>, id: number): { x: number; y: number } | null {
    const box = elements.current.get(id)?.getBoundingClientRect();
    return box ? { x: box.left + box.width / 2, y: box.top + box.height / 2 } : null;
}
