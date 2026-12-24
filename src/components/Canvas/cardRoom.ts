/**
 * Room for a card that is being opened. As it grows past the edge of what can
 * be seen, the canvas slides along with it, and steps back where the card is
 * taller than that. It goes back to where it was as the card closes. A card with
 * nothing inside to go into is come close to instead: it opens, spreads out
 * sideways and fills the canvas.
 */

import { canvasCovered, useCanvasStore } from '../../store/canvasStore';
import { prefersReducedMotion } from '../../motion/spring';
import { whenLetGo } from './pressed';

/** As long as a card takes to unfold (`--motion-unfold`), and a frame or two. */
const UNFOLDING_MS = 320;
/** How long a card that is still growing then is followed: a slow computer begins late to draw it. */
const FOLLOWED_MS = 2000;
/** This long as large as it was, it has stopped growing. */
const SETTLED_MS = 80;
const CLEAR = 16;
/** How far it steps back at most: past that the card could not be read. */
const LEAST = 0.6;
/** How near it comes to a card at most: as a hand can. */
const NEAREST = 2;
/** And at least: where the dock leaves no room at all, the size that fits is below nothing. */
export const LEAST_NEAR = 0.1;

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
/** Whether the card that fills the canvas now was open before. */
let openBefore = false;
/** How wide the card was that spreads out, folds up again, or shows something else in its room. */
let wide: { nodeId: string; width: number } | null = null;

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
    const near = Math.max(LEAST_NEAR, Math.min(NEAREST, (width * zoom) / box.width, (height * zoom) / box.height));
    return {
        zoom: near,
        pan: {
            x: canvasRect.width / 2 - ((box.left + box.width / 2 - canvasRect.left - pan.x) / zoom) * near,
            y: covered.top + CLEAR + height / 2 - ((box.top + box.height / 2 - canvasRect.top - pan.y) / zoom) * near,
        },
    };
}

const cardOf = (nodeId: string) => document.querySelector<HTMLElement>(`[data-canvas-node-root="${CSS.escape(nodeId)}"] > *`);

/** The card that was come close to, until it is left or taken off the canvas. */
export const cardClose = (): string | null => {
    const { roomNodeId } = useCanvasStore.getState();
    return roomNodeId && cardOf(roomNodeId) ? roomNodeId : null;
};

/** Come close to this card, until {@link stepBack} or it is closed. */
export function comeClose(nodeId: string): void {
    const { openNodeId, roomNodeId } = useCanvasStore.getState();
    // A hand has moved the canvas since: back to it.
    if (roomNodeId === nodeId) return makeRoomFor(nodeId);
    openBefore = openNodeId === nodeId;
    wide = { nodeId, width: cardOf(nodeId)?.offsetWidth ?? 0 };
    useCanvasStore.setState({ openNodeId: nodeId, roomNodeId: nodeId });
}

/** Away from the card that fills the canvas, to how it was before. False when none does. */
export function stepBack(): boolean {
    const nodeId = cardClose();
    if (!nodeId) return false;
    wide = { nodeId, width: cardOf(nodeId)?.offsetWidth ?? 0 };
    useCanvasStore.getState().setOpenNode(openBefore ? nodeId : null);
    return true;
}

/** Follow this card while it opens; with none, give the room back as the last one closes. */
export function makeRoomFor(nodeId: string | null): void {
    if (nodeId) follow(nodeId, nodeId === cardClose() ? closeTo : roomFor);
    else stay = whenLetGo(() => follow(null, roomFor));
    spread();
}

/** A card that has become wider or narrower at once gets there as it unfolds. */
function spread(): void {
    const card = wide && cardOf(wide.nodeId);
    if (!wide || !card || card.offsetWidth === wide.width) return;
    const from = wide.width;
    wide = wide.nodeId === cardClose() ? { nodeId: wide.nodeId, width: card.offsetWidth } : null;
    if (!from || prefersReducedMotion()) return;
    card.animate(
        [{ width: `${from}px`, overflow: 'clip' }, { width: `${card.offsetWidth}px`, overflow: 'clip' }],
        { duration: UNFOLDING_MS, easing: 'cubic-bezier(0.2, 0.8, 0.2, 1)' },
    );
}

function follow(nodeId: string | null, view: (card: HTMLElement, from: View) => View): void {
    stay();
    cancelAnimationFrame(frame);
    let start: number | undefined;
    let size = { width: 0, height: 0 };
    let grew = 0;
    const during = prefersReducedMotion() ? 0 : UNFOLDING_MS;
    let from = viewNow();
    const step = (now: number) => {
        frame = 0;
        start ??= now;
        const canvas = useCanvasStore.getState();
        // A hand has moved the canvas since: it stays where it was put.
        if (mine && (canvas.pan !== mine.pan || canvas.zoom !== mine.zoom)) {
            home = mine = null;
            from = viewNow();
        }
        const card = nodeId === null ? null : cardOf(nodeId);
        if (card && !home) home = mine = viewNow();
        if (!home) return;
        const to = card ? view(card, home) : home;
        // In canvas units, which no view changes.
        const box = card?.getBoundingClientRect();
        const is = box ? { width: box.width / canvas.zoom, height: box.height / canvas.zoom } : size;
        if (Math.abs(is.width - size.width) > 0.5 || Math.abs(is.height - size.height) > 0.5) [grew, size] = [now, is];
        const part = during ? 1 - Math.max(0, 1 - (now - start) / during) ** 3 : 1;
        const along = (a: number, b: number) => a + (b - a) * part;
        if (to.zoom !== canvas.zoom || to.pan.x !== canvas.pan.x || to.pan.y !== canvas.pan.y) {
            useCanvasStore.setState({ zoom: along(from.zoom, to.zoom), pan: { x: along(from.pan.x, to.pan.x), y: along(from.pan.y, to.pan.y) } });
            mine = viewNow();
        }
        if (now - start < during || (now - grew < SETTLED_MS && now - start < FOLLOWED_MS)) frame = requestAnimationFrame(step);
        else if (!card) home = mine = null;
    };
    frame = requestAnimationFrame(step);
}
