import { useEffect, useMemo } from 'react';
import { endWalk, resolveKeydown } from './arbiter';
import { registerBindingSet } from './registry';
import type { BindingEntry, BindingSet } from './types';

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

export function useModalKeymap(id: string, open: boolean, entries: BindingEntry[] = []): void {
    useBindingSet(useMemoBindingSet(id, open, entries));
}

function useMemoBindingSet(id: string, open: boolean, entries: BindingEntry[]): BindingSet | null {
    // Callers memoize non-empty entry arrays; empty modal blockers remain stable.
    const key = entries.length === 0 ? EMPTY_ENTRIES : entries;
    return useMemo(() => open ? { id, scope: 'modal', entries: key } : null, [id, open, key]);
}

const EMPTY_ENTRIES: BindingEntry[] = [];
