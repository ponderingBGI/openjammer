/**
 * What is done to a card by its name: "remove the piano", "open drums", "mute
 * mic". Read from the words, and not offered while only the name is typed:
 * that adds one.
 */

import { nodeName } from '../../engine/registry';
import type { GraphNode, NodeData } from '../../engine/types';
import { wordsForKind } from '../../core/kindWords';
import { CORE_KIND_KEY } from '../../core/nodeKeys';
import { useCanvasNavigationStore } from '../../store/canvasNavigationStore';
import type { Action } from '../../store/commandRegistry';
import { useGraphStore } from '../../store/graphStore';
import { canvasVerbs } from '../Canvas/canvasVerbs';
import { comeClose } from '../Canvas/cardRoom';
import { goInside } from '../Canvas/goInside';

const graph = () => useGraphStore.getState();
const kindOf = (node: GraphNode) => String((node.data as Record<string, unknown>)[CORE_KIND_KEY]);

/** How a card is muted that has a button for it. */
const MUTES: Readonly<Record<string, { is: (data: Record<string, unknown>) => boolean; to: (mute: boolean) => Partial<NodeData> }>> = {
    'audio.in': { is: ({ mute }) => Number(mute ?? 0) >= 0.5, to: (mute) => ({ mute: mute ? 1 : 0 }) as Partial<NodeData> },
    'audio.out': { is: ({ isMuted }) => isMuted === true, to: (isMuted) => ({ isMuted }) as Partial<NodeData> },
};

const VERBS: Readonly<Record<'Remove' | 'Open' | 'Mute' | 'Unmute', { said: string; run: (node: GraphNode) => void; can?: (node: GraphNode) => boolean }>> = {
    Remove: { said: 'remove|delete|erase|throw away|get rid of', run: ({ id }) => { graph().selectNodes([id]); canvasVerbs.remove(); } },
    Open: { said: 'open|show|go to|look at|find|zoom to|zoom in on', run: (node) => { graph().selectNodes([node.id]); if (!goInside(node)) comeClose(node.id); } },
    Mute: { said: 'mute', run: (node) => graph().updateNodeData(node.id, MUTES[kindOf(node)]!.to(true)), can: (node) => MUTES[kindOf(node)]?.is(node.data as Record<string, unknown>) === false },
    Unmute: { said: 'unmute', run: (node) => graph().updateNodeData(node.id, MUTES[kindOf(node)]!.to(false)), can: (node) => MUTES[kindOf(node)]?.is(node.data as Record<string, unknown>) === true },
};

/** 3 when `said` is the card's name, 2 when it is another word for what it is, 1 when its name begins so. */
function called(said: string, node: GraphNode): number {
    const name = nodeName(node).toLowerCase();
    if (name === said) return 3;
    if (wordsForKind(kindOf(node)).includes(said)) return 2;
    return name.startsWith(said) ? 1 : 0;
}

export interface CardSaid {
    action: Action;
    /** The words say the whole name, not only how it begins. */
    whole: boolean;
}

/** What the words do to a card that is in sight: of two with one name the chosen one, else the last that was added. */
export function cardSaid(words: string): CardSaid | undefined {
    const said = words.trim().toLowerCase().replace(/\s+/g, ' ');
    for (const [does, { said: verbs, run, can }] of Object.entries(VERBS)) {
        const name = new RegExp(`^(?:${verbs}) (?:the |my )?(.+)$`).exec(said)?.[1];
        if (!name) continue;
        const { getNodesAtLevel, selectedNodeIds } = graph();
        let best: { node: GraphNode; worth: number } | undefined;
        for (const node of getNodesAtLevel(useCanvasNavigationStore.getState().currentViewNodeId)) {
            const fits = can?.(node) === false ? 0 : called(name, node);
            const worth = fits && fits + (selectedNodeIds.has(node.id) ? 0.5 : 0);
            if (worth && worth >= (best?.worth ?? 0)) best = { node, worth };
        }
        if (!best) continue;
        const { node, worth } = best;
        return {
            whole: worth >= 2,
            action: { id: `card.${does.toLowerCase()}`, title: `${does} ${nodeName(node)}`, group: 'Canvas', ...(worth >= 2 && { aka: [said] }), targets: ['global'], surfaces: ['palette'], run: () => run(graph().nodes.get(node.id) ?? node) },
        };
    }
    return undefined;
}
