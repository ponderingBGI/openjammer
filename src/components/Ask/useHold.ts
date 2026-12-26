/** A key or a button that does one thing when tapped, and another when it is held on. */

import { useCallback, useEffect, useRef } from 'react';

/** A tap is over by now. */
export const HELD_AFTER_MS = 350;
/** A timer that comes so much too late says that the page stood still. */
const LATE_MS = 60;
/** So long it then waits to hear whether they let go meanwhile. */
const CATCHES_UP_MS = 80;

/**
 * Call `onHeld` once it was held on, unless what this gives is called before.
 * Where the page stood still it is told of a tap's end late, after the timer:
 * a tap is not to be taken for a hold then.
 */
export function whenHeld(onHeld: () => void, after = HELD_AFTER_MS): () => void {
    let due = performance.now() + after;
    const look = () => {
        const now = performance.now();
        if (now - due <= LATE_MS) return onHeld();
        due = now + CATCHES_UP_MS;
        timer = setTimeout(look, CATCHES_UP_MS);
    };
    let timer = setTimeout(look, after);
    return () => clearTimeout(timer);
}

const MODIFIERS = ['Control', 'Meta', 'Shift', 'Alt'];

/** Gives what to call as the key goes down: `onHeld` follows unless it comes up before. */
export function useHold(): (code: string, onHeld: () => void) => void {
    const letGo = useRef<(() => void) | null>(null);
    useEffect(() => () => letGo.current?.(), []);

    return useCallback((code: string, onHeld: () => void) => {
        letGo.current?.();
        const end = () => {
            leave();
            window.removeEventListener('keyup', up, true);
            window.removeEventListener('blur', end);
            letGo.current = null;
        };
        const leave = whenHeld(() => {
            end();
            onHeld();
        });
        // On a Mac no key says that it came up while Command is down: letting go of Command ends it too.
        const up = (event: KeyboardEvent) => (event.code === code || MODIFIERS.includes(event.key)) && end();
        window.addEventListener('keyup', up, true);
        window.addEventListener('blur', end);
        letGo.current = end;
    }, []);
}
