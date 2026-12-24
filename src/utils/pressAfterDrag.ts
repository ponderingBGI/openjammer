/**
 * WebKitGTK (the desktop app on Linux) never says that the pointer came up at
 * the end of a drag. It takes the button for held, and says the next press only
 * as `mousedown`: what listens for `pointerdown` would miss it. So that press is
 * said here. Where a browser says it by itself, nothing happens.
 */
export function pressAfterDrag(): () => void {
    const stop = new AbortController();
    const options = { capture: true, signal: stop.signal };
    /** The pointer that began a drag and has not been heard of since. */
    let missed: number | null = null;
    let pointer = 1;
    window.addEventListener('pointerdown', ({ pointerId }) => {
        pointer = pointerId;
        if (pointerId === missed) missed = null;
    }, options);
    // Not at its end: what was dragged may be gone by then, and nobody would hear of it.
    window.addEventListener('dragstart', () => { missed = pointer; }, options);
    window.addEventListener('mousedown', (event) => {
        // With a second button down, no browser says a pointer.
        if (missed === null || event.buttons & (event.buttons - 1)) return;
        const { bubbles, cancelable, composed, view, detail, screenX, screenY, clientX, clientY, button, buttons, ctrlKey, shiftKey, altKey, metaKey } = event;
        event.target?.dispatchEvent(new PointerEvent('pointerdown', {
            bubbles, cancelable, composed, view, detail, screenX, screenY, clientX, clientY, button, buttons, ctrlKey, shiftKey, altKey, metaKey,
            pointerId: missed, pointerType: 'mouse', isPrimary: true, pressure: 0.5,
        }));
    }, options);
    return () => stop.abort();
}
