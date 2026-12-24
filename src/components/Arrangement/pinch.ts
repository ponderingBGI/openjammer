/**
 * Two fingers on `element`: how much further apart they went, where their
 * middle is now and how far it moved. What the first finger had taken hold of
 * is let go as it was. Told by touches and not by pointers, for the browser
 * takes those away as soon as it scrolls.
 */
export function onPinch(element: HTMLElement, pinched: (factor: number, at: { x: number; y: number }, moved: { x: number; y: number }) => void): () => void {
    /** The one finger that is down, and on what. */
    let first: { id: number; on: Element } | null = null;
    let last: { x: number; y: number; apart: number } | null = null;

    const spread = ([a, b]: TouchList) => ({
        x: (a!.clientX + b!.clientX) / 2,
        y: (a!.clientY + b!.clientY) / 2,
        // Fingers above each other zoom nothing sideways by a pixel's tremble.
        apart: Math.max(24, Math.hypot(a!.clientX - b!.clientX, a!.clientY - b!.clientY)),
    });
    const pressed = (event: PointerEvent) => {
        if (event.pointerType !== 'touch') return;
        if (event.isPrimary) {
            first = { id: event.pointerId, on: event.target as Element };
            return;
        }
        event.stopPropagation();
        first?.on.dispatchEvent(new PointerEvent('pointercancel', { bubbles: true, pointerId: first.id, pointerType: 'touch', isPrimary: true }));
        first = null;
    };
    const touched = (event: TouchEvent) => {
        last = event.targetTouches.length && event.touches.length === 2 ? spread(event.touches) : null;
        if (last) event.preventDefault();
    };
    const moved = (event: TouchEvent) => {
        if (!last || event.touches.length !== 2) return;
        event.preventDefault();
        const now = spread(event.touches);
        pinched(now.apart / last.apart, now, { x: now.x - last.x, y: now.y - last.y });
        last = now;
    };
    element.addEventListener('pointerdown', pressed, true);
    element.addEventListener('touchstart', touched, { passive: false });
    element.addEventListener('touchmove', moved, { passive: false });
    element.addEventListener('touchend', touched, { passive: false });
    element.addEventListener('touchcancel', touched);
    return () => {
        element.removeEventListener('pointerdown', pressed, true);
        element.removeEventListener('touchstart', touched);
        element.removeEventListener('touchmove', moved);
        element.removeEventListener('touchend', touched);
        element.removeEventListener('touchcancel', touched);
    };
}
