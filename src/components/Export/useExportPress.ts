/**
 * What an export button does: a press writes the song at once, a held or a
 * right press opens the choices (format, each track on its own).
 */

import { useCallback, useEffect, useRef } from 'react';

/** As long as the metronome is held for its count-in. */
export const HELD_MS = 450;

export function useExportPress() {
    const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
    const opened = useRef(false);
    const letGo = useCallback(() => clearTimeout(timer.current), []);
    useEffect(() => letGo, [letGo]);
    const choose = () => {
        letGo();
        opened.current = true;
        window.dispatchEvent(new CustomEvent('openjammer:export-as'));
    };
    return {
        onPointerDown: (event: { button: number }) => {
            opened.current = false;
            if (event.button === 0) timer.current = setTimeout(choose, HELD_MS);
        },
        onPointerUp: letGo,
        onPointerLeave: letGo,
        onPointerCancel: letGo,
        onContextMenu: (event: { preventDefault: () => void }) => {
            event.preventDefault();
            // A finger that rests asks for the menu too, once it has opened.
            if (!opened.current) choose();
        },
        onClick: (event: { detail: number }) => {
            letGo();
            // A key's press has no count, and was never held.
            if (event.detail === 0 || !opened.current) window.dispatchEvent(new CustomEvent('openjammer:export-song'));
            opened.current = false;
        },
    };
}
