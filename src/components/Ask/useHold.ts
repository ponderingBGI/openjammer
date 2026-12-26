/** A key that opens something when tapped, and does something else when it is held on. */

import { useCallback, useEffect, useRef } from 'react';

/** A tap is over by now. */
export const HELD_AFTER_MS = 200;

const MODIFIERS = ['Control', 'Meta', 'Shift', 'Alt'];

/** Gives what to call as the key goes down: `onHeld` follows unless it comes up before. */
export function useHold(): (code: string, onHeld: () => void) => void {
    const letGo = useRef<(() => void) | null>(null);
    useEffect(() => () => letGo.current?.(), []);

    return useCallback((code: string, onHeld: () => void) => {
        letGo.current?.();
        const end = () => {
            clearTimeout(timer);
            window.removeEventListener('keyup', up, true);
            window.removeEventListener('blur', end);
            letGo.current = null;
        };
        const timer = setTimeout(() => {
            end();
            onHeld();
        }, HELD_AFTER_MS);
        // On a Mac no key says that it came up while Command is down: letting go of Command ends it too.
        const up = (event: KeyboardEvent) => (event.code === code || MODIFIERS.includes(event.key)) && end();
        window.addEventListener('keyup', up, true);
        window.addEventListener('blur', end);
        letGo.current = end;
    }, []);
}
