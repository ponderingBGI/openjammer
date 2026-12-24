import { useCanvasStore } from '../../store/canvasStore';
import type { Position } from '../../engine/types';
import { pinchThrough } from './flight';

/** How far a finger goes before it is a pull and no tap. */
const SLOP = 8;
/** How long a still finger lies before it is held, in ms. */
const HOLD = 500;

/**
 * What takes its own fingers (the keys, a pad, a dial: it says `touch-action:
 * none`), or what the browser scrolls.
 */
function takesFingers(from: Element, canvas: Element): boolean {
    for (let at: Element | null = from; at && at !== canvas; at = at.parentElement) {
        const { touchAction, overflowY, overflowX } = getComputedStyle(at);
        if (touchAction === 'none') return true;
        if (/auto|scroll/.test(overflowY) && at.scrollHeight > at.clientHeight) return true;
        if (/auto|scroll/.test(overflowX) && at.scrollWidth > at.clientWidth) return true;
    }
    return false;
}

const isPaper = (target: Element) => target.matches('.node-canvas, .node-canvas-stage, .node-canvas-world, .node-canvas-content');

/** One finger that pulls a card or a cable, told to the canvas as the mouse it knows. */
function asMouse() {
    let over: Element | null = null;
    const say = (type: string, on: Element, at: Position, buttons: number, relatedTarget: Element | null = null) =>
        on.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, view: window, button: 0, buttons, clientX: at.x, clientY: at.y, relatedTarget }));
    const move = (at: Position, buttons: number) => {
        const under = document.elementFromPoint(at.x, at.y) ?? document.body;
        if (under !== over) {
            if (over?.isConnected) say('mouseout', over, at, buttons, under);
            say('mouseover', under, at, buttons, over);
            over = under;
        }
        say('mousemove', under, at, buttons);
        return under;
    };
    return {
        down(on: Element, at: Position) { over = on; say('mousedown', on, at, 1); },
        move(at: Position) { move(at, 1); },
        up(at: Position) { say('mouseup', move(at, 0), at, 0); },
    };
}

/**
 * Fingers on the canvas: one on the paper moves it, one on a card or a socket
 * pulls that, two move and zoom, and one held still is `held`.
 */
export function attachTouch(canvas: HTMLElement, held: (target: Element, at: Position) => void): () => void {
    const fingers = new Map<number, Position>();
    let holding: ReturnType<typeof setTimeout> | undefined;
    let pull: { id: number; from: Position; target: Element; moving?: true; hand?: ReturnType<typeof asMouse> } | null = null;

    /** The middle of two fingers and how far apart they are. */
    const spread = () => {
        const [a, b] = [...fingers.values()] as [Position, Position];
        return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, apart: Math.max(1, Math.hypot(a.x - b.x, a.y - b.y)) };
    };
    const endPull = () => {
        if (pull?.hand) pull.hand.up(fingers.get(pull.id) ?? pull.from);
        pull = null;
    };

    const down = (event: PointerEvent) => {
        const target = event.target as Element;
        if (event.pointerType !== 'touch' || fingers.size === 2 || takesFingers(target, canvas)) return;
        const at = { x: event.clientX, y: event.clientY };
        fingers.set(event.pointerId, at);
        clearTimeout(holding);
        if (fingers.size === 2) return endPull();
        pull = { id: event.pointerId, from: at, target };
        holding = setTimeout(() => {
            pull = null;
            // Letting go is no tap.
            target.addEventListener('touchend', (end) => end.preventDefault(), { once: true, passive: false });
            held(target, at);
        }, HOLD);
    };
    const move = (event: PointerEvent) => {
        const last = fingers.get(event.pointerId);
        if (!last) return;
        const at = { x: event.clientX, y: event.clientY };
        const { panBy, zoomTo } = useCanvasStore.getState();
        if (fingers.size === 2) {
            const before = spread();
            fingers.set(event.pointerId, at);
            const now = spread();
            panBy({ x: now.x - before.x, y: now.y - before.y });
            const factor = now.apart / before.apart;
            if (pinchThrough(factor, document.elementFromPoint(now.x, now.y))) return;
            const { left, top } = canvas.getBoundingClientRect();
            zoomTo(useCanvasStore.getState().zoom * factor, { x: now.x - left, y: now.y - top });
            return;
        }
        if (pull?.id !== event.pointerId) return;
        if (!pull.moving) {
            if (Math.hypot(at.x - pull.from.x, at.y - pull.from.y) < SLOP) return;
            pull.moving = true;
            clearTimeout(holding);
            if (!isPaper(pull.target)) (pull.hand = asMouse()).down(pull.target, pull.from);
        }
        fingers.set(event.pointerId, at);
        if (pull.hand) pull.hand.move(at);
        else panBy({ x: at.x - last.x, y: at.y - last.y });
    };
    const up = (event: PointerEvent) => {
        if (!fingers.has(event.pointerId)) return;
        clearTimeout(holding);
        if (pull?.id === event.pointerId) endPull();
        fingers.delete(event.pointerId);
    };

    canvas.addEventListener('pointerdown', down);
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', up);
    return () => {
        canvas.removeEventListener('pointerdown', down);
        clearTimeout(holding);
        window.removeEventListener('pointermove', move);
        window.removeEventListener('pointerup', up);
        window.removeEventListener('pointercancel', up);
    };
}
