/** Which end of which fader (`ctl.morph`) listens to the dials being turned: one at a time, and none after a reload. */

import { create } from 'zustand';
import type { Listening } from './morph';

/** `node` is the fader's store id. */
export const useListening = create<{ listening: Listening | null }>(() => ({ listening: null }));

let stop: (() => void) | null = null;

/** Escape ends it wherever the person is by then: its card may be out of sight, a level up. */
export function listenWith(listening: Listening | null): void {
    stop?.();
    stop = null;
    if (listening && typeof window !== 'undefined') {
        const escape = (event: KeyboardEvent) => {
            if (event.key !== 'Escape') return;
            event.stopPropagation();
            listenWith(null);
        };
        window.addEventListener('keydown', escape, true);
        stop = () => window.removeEventListener('keydown', escape, true);
    }
    useListening.setState({ listening });
}
