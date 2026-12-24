/**
 * Room for a card that is being opened. As it grows past the edge of what can
 * be seen, the canvas slides along with it, and steps back where the card is
 * taller than that. It goes back to where it was as the card closes. A card with
 * nothing inside to go into is come close to instead: it fills the canvas.
 */

import { canvasCovered, useCanvasStore } from '../../store/canvasStore';
import { prefersReducedMotion } from '../../motion/spring';
import { whenLetGo } from './pressed';

/** As long as a card takes to unfold (`--motion-unfold`), and a frame or two. */
const UNFOLDING_MS = 320;
const CLEAR = 16;
/** How far it steps back at most: past that the card could not be read. */
const LEAST = 0.6;
/** How near it comes to a card at most: as a hand can. */
const NEAREST = 2;

interface View {
    pan: { x: number; y: number };
    zoom: number;
}

const viewNow = (): View => {
    const { pan, zoom } = useCanvasStore.getState();
    return { pan, zoom };
};

/** Where the canvas was before a card was opened, and where that has put it. */
let home: View | null = null;
let mine: View | null = null;
let frame = 0;
/** Calls off the way back that waits for a press to end. */
let stay = () => {};
/** The card that fills the canvas now. */
let close: string | null = null;

/** The canvas is still sliding for a card that opens or closes. */
export const makingRoom = (): boolean => frame !== 0;

/** The canvas as `from` has it, moved so that all of this card is seen. */
function roomFor(card: HTMLElement, from: View): View {
    const { canvasRect, pan, zoom } = useCanvasStore.getState();
    const covered = canvasCovered();
    const box = card.getBoundingClientRect();
    // The card in canvas units, which no view changes.
    const middle = (box.left + box.width / 2 - canvasRect.left - pan.x) / zoom;
    const top = (box.top - canvasRect.top - pan.y) / zoom;
    const height = box.height / zoom;
    const room = canvasRect.height - covered.top - covered.bottom - CLEAR;
    const nearer = Math.min(from.zoom, Math.max(from.zoom * LEAST, room / height));
    // It steps back about the card's own head, so that stays where it was pressed as long as it can.
    const head = from.pan.y + top * from.zoom;
    const over = head + height * nearer - (canvasRect.height - covered.bottom - CLEAR);
    const up = Math.max(0, Math.min(over, head - covered.top));
    return nearer === from.zoom && up === 0 ? from : {
        zoom: nearer,
        pan: { x: from.pan.x + middle * (from.zoom - nearer), y: head - up - top * nearer },
    };
}

/** The canvas with this card in the middle, as large as it fits. */
function closeTo(card: HTMLElement): View {
    const { canvasRect, pan, zoom } = useCanvasStore.getState();
    const covered = canvasCovered();
    const box = card.getBoundingClientRect();
    const [width, height] = [canvasRect.width - 2 * CLEAR, canvasRect.height - covered.top - covered.bottom - 2 * CLEAR];
    const near = Math.min(NEAREST, (width * zoom) / box.width, (height * zoom) / box.height);
    return {
        zoom: near,
        pan: {
            x: canvasRect.width / 2 - ((box.left + box.width / 2 - canvasRect.left - pan.x) / zoom) * near,
            y: covered.top + CLEAR + height / 2 - ((box.top + box.height / 2 - canvasRect.top - pan.y) / zoom) * near,
        },
    };
}

/** The card that was come close to, until it is left. */
export const cardClose = (): string | null => close;

/** Come close to this card, until {@link stepBack} or it is closed. */
export function comeClose(nodeId: string): void {
    close = nodeId;
    follow(nodeId, closeTo);
}

/** Away from the card that fills the canvas, to where it was open before. False when none does, or a hand has moved on since. */
export function stepBack(): boolean {
    const { pan, zoom } = useCanvasStore.getState();
    const there = close !== null && mine !== null && pan === mine.pan && zoom === mine.zoom;
    if (there) makeRoomFor(close);
    close = null;
    return there;
}

/** Follow this card while it opens; with none, give the room back as the last one closes. */
export function makeRoomFor(nodeId: string | null): void {
    close = null;
    if (nodeId) follow(nodeId, roomFor);
    else stay = whenLetGo(() => follow(null, roomFor));
}

function follow(nodeId: string | null, view: (card: HTMLElement, from: View) => View): void {
    stay();
    cancelAnimationFrame(frame);
    const start = performance.now();
    const during = prefersReducedMotion() ? 0 : UNFOLDING_MS;
    let from = viewNow();
    const step = (now: number) => {
        frame = 0;
        const canvas = useCanvasStore.getState();
        // A hand has moved the canvas since: it stays where it was put.
        if (mine && (canvas.pan !== mine.pan || canvas.zoom !== mine.zoom)) {
            home = mine = null;
            from = viewNow();
        }
        const card = nodeId === null ? null : document.querySelector<HTMLElement>(`[data-canvas-node-root="${CSS.escape(nodeId)}"] > *`);
        if (card && !home) home = mine = viewNow();
        if (!home) return;
        const to = card ? view(card, home) : home;
        const part = during ? 1 - Math.max(0, 1 - (now - start) / during) ** 3 : 1;
        const along = (a: number, b: number) => a + (b - a) * part;
        if (to.zoom !== canvas.zoom || to.pan.x !== canvas.pan.x || to.pan.y !== canvas.pan.y) {
            useCanvasStore.setState({ zoom: along(from.zoom, to.zoom), pan: { x: along(from.pan.x, to.pan.x), y: along(from.pan.y, to.pan.y) } });
            mine = viewNow();
        }
        if (now - start < during) frame = requestAnimationFrame(step);
        else if (!card) home = mine = null;
    };
    frame = requestAnimationFrame(step);
}
