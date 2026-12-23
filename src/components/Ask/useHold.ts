/** A key that opens something when tapped, and does more for as long as it is held. */

import { useCallback, useEffect, useRef, useState } from 'react';

/** A tap is over by now. */
export const HELD_AFTER_MS = 200;

const MODIFIERS = ['Control', 'Meta', 'Shift', 'Alt'];

export function useHold(): { held: boolean; press: (code: string) => void } {
    const [held, setHeld] = useState(false);
    const letGo = useRef<(() => void) | null>(null);
    useEffect(() => () => letGo.current?.(), []);

    const press = useCallback((code: string) => {
        letGo.current?.();
        const timer = setTimeout(() => setHeld(true), HELD_AFTER_MS);
        const end = () => {
            clearTimeout(timer);
            window.removeEventListener('keyup', up, true);
            window.removeEventListener('blur', end);
            letGo.current = null;
            setHeld(false);
        };
        // On a Mac no key says that it came up while Command is down: letting go of Command ends it too.
        const up = (event: KeyboardEvent) => (event.code === code || MODIFIERS.includes(event.key)) && end();
        window.addEventListener('keyup', up, true);
        window.addEventListener('blur', end);
        letGo.current = end;
    }, []);

    return { held, press };
}
