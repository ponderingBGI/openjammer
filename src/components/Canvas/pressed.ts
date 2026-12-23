/**
 * What the canvas does by itself waits while a button or a finger is down:
 * a card that slides away under a press is not the one that gets the click, and
 * one in the hand must not drift from it.
 */

let pressed = false;
const waiting = new Set<() => void>();

/** Run this now, or once the press is over and its click has been answered. Returns how to call it off. */
export function whenLetGo(run: () => void): () => void {
    if (pressed) waiting.add(run);
    else run();
    return () => { waiting.delete(run); };
}

/** Feel for presses until the canvas goes. */
export function feelPresses(): () => void {
    const press = () => { pressed = true; };
    const letGo = () => {
        pressed = false;
        if (!waiting.size) return;
        requestAnimationFrame(() => {
            if (pressed) return;
            const all = [...waiting];
            waiting.clear();
            for (const run of all) run();
        });
    };
    window.addEventListener('pointerdown', press, true);
    window.addEventListener('pointerup', letGo, true);
    window.addEventListener('pointercancel', letGo, true);
    window.addEventListener('blur', letGo);
    return () => {
        window.removeEventListener('pointerdown', press, true);
        window.removeEventListener('pointerup', letGo, true);
        window.removeEventListener('pointercancel', letGo, true);
        window.removeEventListener('blur', letGo);
        pressed = false;
        waiting.clear();
    };
}
