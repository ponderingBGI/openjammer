/** Every card of the level in view: asked for, or because something that was just put on it is not seen. */

import { oncePainted, Spring } from '../../motion/spring';
import { useCanvasNavigationStore } from '../../store/canvasNavigationStore';
import { canvasCovered, useCanvasStore, wholeView, type Flight } from '../../store/canvasStore';
import { useGraphStore } from '../../store/graphStore';
import { canvasInSight } from '../../utils/canvasInSight';
import type { CardBox } from '../../utils/spawnPlacement';
import { between, type Camera } from './camera';
import { isFar } from './farness';
import { drawnSizes, levelBounds, seenAt } from './levelBounds';

export function showWhole(): void {
    const bounds = levelBounds();
    const seen = canvasInSight();
    if (!bounds || !seen) return;
    if (bounds.x >= seen.left && bounds.y >= seen.top && bounds.x + bounds.width <= seen.right && bounds.y + bounds.height <= seen.bottom) return;
    showAll();
}

const viewNow = (): Camera => {
    const { pan, zoom } = useCanvasStore.getState();
    return { ...pan, k: zoom };
};

/** The way between these two, where it goes from tiles to cards or back. */
function flightOf(from: Camera, to: Camera): Flight | null {
    if (isFar(from.k) === isFar(to.k)) return null;
    const [near, far] = isFar(from.k) ? [to, from] : [from, to];
    const level = useCanvasNavigationStore.getState().currentViewNodeId;
    const sizeOf = drawnSizes();
    const seen = [...useGraphStore.getState().nodes.values()].filter((node) => {
        if ((node.parentId ?? null) !== level) return false;
        const { width, height } = sizeOf(node);
        const [x, y] = [near.k * node.position.x + near.x, near.k * node.position.y + near.y];
        return x < window.innerWidth && y < window.innerHeight && x + near.k * width > 0 && y + near.k * height > 0;
    });
    return { near: near.k, far: far.k, ids: new Set(seen.map(({ id }) => id)) };
}

/** Glide to where the canvas is seen like this. A hand that moves it meanwhile has it. */
function glideTo(to: Camera): void {
    const from = viewNow();
    const flight = flightOf(from, to);
    // Another glide begun before this one was seen to begin finds this pan its own, and this one does not.
    let mine = { x: from.x, y: from.y };
    useCanvasStore.setState({ flight, pan: mine });
    /** Whether something else has the canvas. */
    const taken = () => {
        const now = useCanvasStore.getState();
        if (now.pan === mine) return false;
        if (flight && now.flight === flight) useCanvasStore.setState({ flight: null });
        return true;
    };
    const spring = new Spring(0, { response: 0.5, rest: 0.001, onFrame: (part) => {
        if (taken()) return spring.stop();
        const { x, y, k } = part === 1 ? to : between(from, to, part);
        useCanvasStore.setState({ pan: (mine = { x, y }), zoom: k, ...(part === 1 ? { flight: null } : {}) });
    } });
    if (flight) oncePainted(() => { if (!taken()) spring.to(1); });
    else spring.to(1);
}

/** Where the canvas was before all of it was shown, on its level. */
let left: { level: string | null; at: Camera } | null = null;

/**
 * Glide to where every card is seen, from wherever the canvas was left. Asked
 * for again there, back to that place. With no card, to where it began.
 */
export function showAll(): void {
    const bounds = levelBounds();
    if (!bounds) return useCanvasStore.getState().resetView();
    const level = useCanvasNavigationStore.getState().currentViewNodeId;
    const now = viewNow();
    const { pan, zoom } = wholeView(bounds, window.innerWidth, window.innerHeight);
    const there = Math.hypot(pan.x - now.x, pan.y - now.y) < 1 && Math.abs(zoom / now.k - 1) < 0.001;
    if (there) return left?.level === level ? glideTo(left.at) : undefined;
    left = { level, at: now };
    glideTo({ ...pan, k: zoom });
}

/** Glide to where all of this is seen, as near as it can be, in the middle of what is free. */
export function flyToBox({ x, y, width, height }: CardBox): void {
    const { pan, zoom } = wholeView({ x, y, width, height, centerX: x + width / 2, centerY: y + height / 2 }, window.innerWidth, window.innerHeight);
    glideTo({ ...pan, k: zoom });
}

/** The same to this card, so near that it can be read and used. */
export function flyTo(nodeId: string): void {
    const node = useGraphStore.getState().nodes.get(nodeId);
    if (node) flyToBox({ ...seenAt(node), ...drawnSizes()(node) });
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
        const root = control.closest<HTMLElement>('[data-canvas-node-root]');
        if (root && isFar(useCanvasStore.getState().zoom)) return flyTo(root.dataset.canvasNodeRoot!);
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
