/**
 * Choosing cards with a box: a drag over the paper, with the cards it touches
 * chosen while it is drawn. It goes on over whatever lies on the canvas and
 * past the edge of the window, until the button is let go; Escape gives back
 * what was chosen before. With Shift it adds to that.
 *
 * It is drawn on the screen and not on the paper, so its line is as thin at
 * any zoom, and by hand and not by React: the canvas is not made again for it.
 */

import { useCanvasStore } from '../../store/canvasStore';
import { useGraphStore } from '../../store/graphStore';
import type { Position } from '../../engine/types';
import { drawnSizes } from './levelBounds';

/** Shorter than this, in screen pixels, it was a press. */
const LEAST = 4;

export interface Rect { x: number; y: number; width: number; height: number }

const between = (a: Position, b: Position): Rect => ({ x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), width: Math.abs(a.x - b.x), height: Math.abs(a.y - b.y) });

interface BoxDrag {
    /** Where it was pressed, on the screen. */
    from: Position;
    /** What shows it, in the canvas's own corner. */
    box: HTMLElement;
    /** Add to what is chosen. */
    adds: boolean;
    /** What is done with the box once it is let go. */
    onDrawn?: (rect: Rect) => void;
}

/** Begin one. What it gives ends it, as Escape does. */
export function selectByBox({ from, box, adds, onDrawn }: BoxDrag): () => void {
    const { screenToCanvas } = useCanvasStore.getState();
    const before = useGraphStore.getState().selectedNodeIds;
    const also = adds ? before : undefined;
    // On the paper, so that it stays where it began when the view moves meanwhile.
    const start = screenToCanvas(from);
    let hand = from;
    let drawn = false;
    let frame = 0;

    const show = () => {
        frame = 0;
        const { canvasToScreen, screenToCanvas: onPaper, canvasRect, zoom } = useCanvasStore.getState();
        const seen = between(canvasToScreen(start), hand);
        if (!drawn && Math.hypot(seen.width, seen.height) < LEAST) return;
        drawn = true;
        box.style.transform = `translate(${seen.x - canvasRect.left}px, ${seen.y - canvasRect.top}px)`;
        box.style.width = `${seen.width}px`;
        box.style.height = `${seen.height}px`;
        box.toggleAttribute('data-on', true);
        const corner = onPaper(seen);
        useGraphStore.getState().selectNodesInRect({ ...corner, width: seen.width / zoom, height: seen.height / zoom }, drawnSizes(), also);
    };
    const soon = () => { frame ||= requestAnimationFrame(show); };

    const end = () => {
        cancelAnimationFrame(frame);
        unfollow();
        box.toggleAttribute('data-on', false);
        window.removeEventListener('mousemove', move, true);
        window.removeEventListener('mouseup', up, true);
        window.removeEventListener('blur', cancel);
        window.removeEventListener('keydown', key, true);
    };
    const finish = () => {
        show();
        end();
        if (drawn) onDrawn?.(between(start, useCanvasStore.getState().screenToCanvas(hand)));
    };
    const cancel = () => {
        end();
        if (drawn) useGraphStore.setState({ selectedNodeIds: before });
    };
    const move = (event: MouseEvent) => {
        // Let go where the window did not hear of it.
        if (!(event.buttons & 1)) return finish();
        hand = { x: event.clientX, y: event.clientY };
        soon();
    };
    const up = (event: MouseEvent) => {
        if (event.button !== 0) return;
        hand = { x: event.clientX, y: event.clientY };
        finish();
    };
    const key = (event: KeyboardEvent) => {
        if (event.key !== 'Escape') return;
        event.preventDefault();
        event.stopImmediatePropagation();
        cancel();
    };
    const unfollow = useCanvasStore.subscribe((now, was) => { if (drawn && (now.pan !== was.pan || now.zoom !== was.zoom)) soon(); });
    window.addEventListener('mousemove', move, true);
    window.addEventListener('mouseup', up, true);
    window.addEventListener('blur', cancel);
    window.addEventListener('keydown', key, true);
    return cancel;
}
