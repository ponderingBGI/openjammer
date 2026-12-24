/**
 * Going into the words of the song (`components/Words`), and staying there:
 * open in one song of a set, they are open in the next one that has any. Light:
 * what the words can do comes with their page (`wordsOpen.ts`).
 */

import type { GraphNode } from '../engine/types';
import { useGraphStore } from '../store/graphStore';
import { useUiViewStore } from '../store/uiViewStore';
import { CORE_KIND_KEY } from './nodeKeys';

/** Set while they are open, for as long as this window is. */
const STAY = 'openjammer.words';

export const isWords = (node: GraphNode): boolean => (node.data as Record<string, unknown>)[CORE_KIND_KEY] === 'text.lyrics';

export function openWords(nodeId: string): void {
    useUiViewStore.getState().openWords(nodeId);
    sessionStorage.setItem(STAY, '1');
}

export function leaveWords(): void {
    sessionStorage.removeItem(STAY);
    useUiViewStore.getState().setSurface('canvas');
    document.querySelector<HTMLElement>('[data-surface-root="canvas"]')?.focus({ preventScroll: true });
}

/** They were open in the song before: once this one's cards are here, its words open too. */
export function followWords(): () => void {
    const look = () => {
        const { nodes } = useGraphStore.getState();
        if (!nodes.size) return;
        stop();
        const node = [...nodes.values()].find(isWords);
        if (node && sessionStorage.getItem(STAY) !== null) openWords(node.id);
    };
    const stop = useGraphStore.subscribe(look);
    look();
    return stop;
}
