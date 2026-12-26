import type { scrollAtEdge } from './edgeScroll';

export type GestureSurface = 'arrangement' | 'pianoroll';

interface PointerGestureLifetime {
    move?: (event: PointerEvent) => void;
    commit: (event: PointerEvent) => void;
    abort: (event?: PointerEvent) => void;
}

const ownedPointerGestureAborts = new Map<GestureSurface, Set<() => void>>();

function abortsFor(surface: GestureSurface) {
    let aborts = ownedPointerGestureAborts.get(surface);
    if (!aborts) {
        aborts = new Set();
        ownedPointerGestureAborts.set(surface, aborts);
    }
    return aborts;
}

/** Whether a drag has the pointer: Escape is its own then. */
export const ownsPointer = (): boolean => ownedPointerGestureAborts.size > 0;

export function abortOwnedPointerGestures(surface: GestureSurface = 'arrangement') {
    for (const abort of [...(ownedPointerGestureAborts.get(surface) ?? [])]) abort();
}

/**
 * The window's pointer is this drag's until it is let go, or Escape takes it
 * back. With an `edge` the timeline goes along while the hand holds on there.
 */
export function ownPointerGesture(pointerId: number, handlers: PointerGestureLifetime, surface: GestureSurface = 'arrangement', edge?: ReturnType<typeof scrollAtEdge>): () => void {
    let live = true;
    let hand: PointerEvent | null = null;
    const paper = edge?.(() => { if (live && hand) handlers.move?.(hand); });
    const finish = (kind: 'commit' | 'abort', event?: PointerEvent) => {
        if (!live) return;
        if (kind === 'commit' && event) handlers.commit(event);
        else handlers.abort(event);
    };
    const move = (event: PointerEvent) => {
        if (!live || event.pointerId !== pointerId) return;
        hand = event;
        handlers.move?.(event);
        if (live) paper?.hold(event);
    };
    const commit = (event: PointerEvent) => { if (event.pointerId === pointerId) finish('commit', event); };
    const abort = (event: PointerEvent) => { if (event.pointerId === pointerId) finish('abort', event); };
    const blur = () => finish('abort');
    const escape = (event: KeyboardEvent) => {
        if (event.key !== 'Escape') return;
        event.preventDefault();
        event.stopImmediatePropagation();
        finish('abort');
    };
    const abortOwned = () => finish('abort');
    abortsFor(surface).add(abortOwned);
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', commit);
    window.addEventListener('pointercancel', abort);
    window.addEventListener('blur', blur);
    window.addEventListener('keydown', escape);
    return () => {
        if (!live) return;
        live = false;
        paper?.stop();
        const aborts = ownedPointerGestureAborts.get(surface);
        aborts?.delete(abortOwned);
        if (aborts?.size === 0) ownedPointerGestureAborts.delete(surface);
        window.removeEventListener('pointermove', move);
        window.removeEventListener('pointerup', commit);
        window.removeEventListener('pointercancel', abort);
        window.removeEventListener('blur', blur);
        window.removeEventListener('keydown', escape);
    };
}

export const POINTER_DRAG_THRESHOLD_PX = 4;
const COPY_DRAG_X_THRESHOLD_PX = 12;
const COARSE_POINTER_THRESHOLD_SCALE = 1.75;
export type GestureAxis = 'horizontal' | 'vertical';

export function gestureThreshold(pointerType: string, copy: boolean) {
    const scale = pointerType === 'touch' || pointerType === 'pen' ? COARSE_POINTER_THRESHOLD_SCALE : 1;
    return { x: (copy ? COPY_DRAG_X_THRESHOLD_PX : POINTER_DRAG_THRESHOLD_PX) * scale, y: POINTER_DRAG_THRESHOLD_PX * scale };
}

/** How far from its edges a clip is trimmed, and no longer moved: always less than half of it. */
export function clipEdgeZone(width: number, pointerType = 'mouse'): number {
    return Math.min(pointerType === 'touch' ? 18 : 10, width / 4);
}

export function thresholdAxis(dx: number, dy: number, pointerType: string, copy: boolean): GestureAxis | null {
    const threshold = gestureThreshold(pointerType, copy);
    if (Math.abs(dx) < threshold.x && Math.abs(dy) < threshold.y) return null;
    return Math.abs(dx) >= Math.abs(dy) ? 'horizontal' : 'vertical';
}

export function createRafPreview<T>(render: (value: T) => void) {
    let frame: number | null = null;
    let latest: T | undefined;
    return {
        schedule(value: T) {
            latest = value;
            if (frame != null) return;
            frame = requestAnimationFrame(() => {
                frame = null;
                const valueToRender = latest;
                latest = undefined;
                if (valueToRender !== undefined) render(valueToRender);
            });
        },
        flush() {
            if (frame != null) cancelAnimationFrame(frame);
            frame = null;
            const valueToRender = latest;
            latest = undefined;
            if (valueToRender !== undefined) render(valueToRender);
        },
        cancel() {
            if (frame != null) cancelAnimationFrame(frame);
            frame = null;
            latest = undefined;
        },
    };
}
