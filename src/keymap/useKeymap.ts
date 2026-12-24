import { useEffect } from 'react';
import { endWalk, resolveKeydown } from './arbiter';
import { registerBindingSet } from './registry';
import type { BindingSet } from './types';

export function useKeymapArbiter(): void {
    useEffect(() => {
        window.addEventListener('keydown', resolveKeydown);
        // Capture, so a handler that stops propagation cannot leave the walk running.
        window.addEventListener('pointerdown', endWalk, true);
        return () => {
            window.removeEventListener('keydown', resolveKeydown);
            window.removeEventListener('pointerdown', endWalk, true);
        };
    }, []);
}

export function useBindingSet(set: BindingSet | null): void {
    useEffect(() => {
        if (!set) return;
        return registerBindingSet(set);
    }, [set]);
}
