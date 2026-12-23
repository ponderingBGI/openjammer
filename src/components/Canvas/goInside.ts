/** Going inside a card, whatever is in there: a group's cards, a written node's source, the song. */

import type { GraphNode } from '../../engine/types';
import { resolveNodeDefinition } from '../../engine/registry';
import { CORE_KIND_KEY } from '../../core/nodeKeys';
import { useCanvasNavigationStore } from '../../store/canvasNavigationStore';
import { useUiViewStore } from '../../store/uiViewStore';
import { nodeKeys } from '../Nodes/selectedNodeKeys';

const isTrack = (node: GraphNode) => (node.data as Record<string, unknown>)[CORE_KIND_KEY] === 'timeline.track';
const holdsCards = (node: GraphNode) => resolveNodeDefinition(node).canEnter !== false && Boolean(node.childIds?.length);

export const hasInside = (node: GraphNode): boolean => Boolean(nodeKeys(node.id)?.inside) || isTrack(node) || holdsCards(node);

/** False when there is nothing in it. */
export function goInside(node: GraphNode): boolean {
    if (nodeKeys(node.id)?.inside?.()) return true;
    if (isTrack(node)) useUiViewStore.getState().setSurface('arrangement');
    else if (holdsCards(node)) useCanvasNavigationStore.getState().enterNode(node.id);
    else return false;
    return true;
}
