/** While another moment is looked at: what stands out in it, and that no hand changes what is not today's. */

import { canvasCovered, useCanvasStore } from '../../store/canvasStore';
import { useGraphStore } from '../../store/graphStore';

/** About how large a card is. */
const CARD = { width: 180, height: 130 };

/** Bring what is marked into sight, where it is not, without a way there. Returns what goes back to where the hand was. */
export function showMarked(ids: readonly string[]): (() => void) | undefined {
    if (!ids.length) return undefined;
    const { canvasRect: { left, top, width, height }, zoom, canvasToScreen, panBy } = useCanvasStore.getState();
    const { nodes } = useGraphStore.getState();
    const boxes = ids.flatMap((id) => {
        const node = nodes.get(id);
        if (!node || node.parentId) return [];
        const { x, y } = canvasToScreen(node.position);
        return [{ left: x, top: y, right: x + CARD.width * zoom, bottom: y + CARD.height * zoom }];
    });
    const [first] = boxes;
    if (!first) return undefined;
    // What was done there is said over the canvas: the card is seen beside it.
    const said = document.querySelector('.oj-look')?.getBoundingClientRect().bottom ?? 0;
    const room = { left, right: left + width, top: Math.max(top + canvasCovered().top, said), bottom: top + height - canvasCovered().bottom };
    if (boxes.some((box) => box.left > room.left && box.right < room.right && box.top > room.top && box.bottom < room.bottom)) return undefined;
    const by = { x: (room.left + room.right - first.left - first.right) / 2, y: (room.top + room.bottom - first.top - first.bottom) / 2 };
    panBy(by);
    const there = useCanvasStore.getState().pan;
    return () => { if (useCanvasStore.getState().pan === there) panBy({ x: -by.x, y: -by.y }); };
}

const PRESSES = ['pointerdown', 'mousedown', 'click', 'dblclick', 'contextmenu'] as const;
/** Keys that look or listen, and change nothing. */
const FREE = new Set(['Escape', 'ArrowLeft', 'ArrowRight', 'Enter', 'Tab', ' ']);

/** A press on the canvas or the timeline picks what is there, and does nothing else. Returns what lets the hands in again. */
export function shield(pick: (id: string | null) => void): () => void {
    const press = (event: Event) => {
        const target = event.target as Element;
        // The middle button and the wheel move the canvas about, as ever.
        if (!target.closest?.('.node-canvas, .arrangement-surface') || (event as MouseEvent).button === 1) return;
        event.preventDefault();
        event.stopPropagation();
        if (event.type !== 'click') return;
        pick(target.closest<HTMLElement>('[data-clip-id]')?.dataset.clipId ?? target.closest<HTMLElement>('[data-canvas-node-root]')?.dataset.canvasNodeRoot ?? null);
    };
    const key = (event: KeyboardEvent) => {
        if ((event.target as Element).closest?.('input, textarea, [contenteditable]')) return;
        if (FREE.has(event.key) && !event.ctrlKey && !event.metaKey) return;
        // From one version to another, where the hand is on the line; elsewhere they move what is chosen.
        if ((event.key === 'ArrowUp' || event.key === 'ArrowDown') && (event.target as Element).closest?.('.oj-steps')) return;
        event.stopPropagation();
        if (event.key === 'Delete' || event.key === 'Backspace') event.preventDefault();
    };
    for (const kind of PRESSES) window.addEventListener(kind, press, true);
    window.addEventListener('keydown', key, true);
    return () => {
        for (const kind of PRESSES) window.removeEventListener(kind, press, true);
        window.removeEventListener('keydown', key, true);
    };
}
