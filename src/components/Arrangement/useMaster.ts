import { MASTER } from '../../core/master';
import { CORE_KIND_KEY } from '../../core/nodeKeys';
import { useGraphStore } from '../../store/graphStore';

/** The song's master, a card of the canvas like any other. */
export const useMaster = (): string | undefined => useGraphStore((state) => {
    for (const node of state.nodes.values()) if (!node.parentId && (node.data as Record<string, unknown>)[CORE_KIND_KEY] === MASTER) return node.id;
    return undefined;
});
