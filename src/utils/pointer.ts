/**
 * Where the pointer is, for what comes up beside it without being pointed at
 * first: a page is only told when the pointer moves.
 */

let at: { x: number; y: number } | null = null;

if (typeof window !== 'undefined') {
    window.addEventListener('pointermove', ({ clientX, clientY }) => { at = { x: clientX, y: clientY }; }, { passive: true, capture: true });
}

/** `null` until it has moved over the page. */
export const pointerNow = () => at;
