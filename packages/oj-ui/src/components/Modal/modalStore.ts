import { useSyncExternalStore } from 'react';

/**
 * How many oj-ui `Modal`s are open now. Something that must stay readable
 * over a dialog (the explain panel) reads this rather than the DOM.
 */
let open = 0;
const listeners = new Set<() => void>();

function notify(): void {
    for (const listener of listeners) listener();
}

/** A `Modal` opened: returns the function that says it closed. */
export function modalOpened(): () => void {
    open += 1;
    notify();
    let closed = false;
    return () => {
        if (closed) return;
        closed = true;
        open -= 1;
        notify();
    };
}

function subscribe(listener: () => void): () => void {
    listeners.add(listener);
    return () => listeners.delete(listener);
}

/** Whether any oj-ui `Modal` is open. */
export function useModalOpen(): boolean {
    return useSyncExternalStore(subscribe, () => open > 0, () => false);
}
