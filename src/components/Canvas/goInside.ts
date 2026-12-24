/** Going inside a card, whatever is in there: a group's cards, a written node's source, the song, its words. */

import type { GraphNode } from '../../engine/types';
import { resolveNodeDefinition } from '../../engine/registry';
import { CORE_KIND_KEY } from '../../core/nodeKeys';
import { isWords, openWords } from '../../core/wordsStay';
import { useCanvasNavigationStore } from '../../store/canvasNavigationStore';
import { useUiViewStore } from '../../store/uiViewStore';
import { nodeKeys } from '../Nodes/selectedNodeKeys';
import { comeClose } from './cardRoom';

const isTrack = (node: GraphNode) => (node.data as Record<string, unknown>)[CORE_KIND_KEY] === 'timeline.track';
const holdsCards = (node: GraphNode) => resolveNodeDefinition(node).canEnter !== false && Boolean(node.childIds?.length);

/** Into what it holds; with nothing in there the card itself spreads out over the canvas (`cardRoom.ts`). */
export function goInside(node: GraphNode): void {
    if (nodeKeys(node.id)?.inside?.()) return;
    if (isTrack(node)) useUiViewStore.getState().setSurface('arrangement');
    else if (isWords(node)) openWords(node.id);
    else if (holdsCards(node)) useCanvasNavigationStore.getState().enterNode(node.id);
    else comeClose(node.id);
}
