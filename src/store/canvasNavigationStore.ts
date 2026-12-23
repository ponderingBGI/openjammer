/**
 * Which level of the canvas is in view: the patch itself (null), or the inside
 * of one of its nodes. Every level keeps its own view. How it looks to go from
 * one to the other is `components/Canvas/flight.ts`, which listens to this.
 */

import { create } from 'zustand';
import type { GraphNode, Position } from '../engine/types';
import { getNodeDimensions, useGraphStore } from './graphStore';
import { useCanvasStore } from './canvasStore';

export interface LevelView {
    pan: Position;
    zoom: number;
}

interface CanvasNavigationState {
    currentViewNodeId: string | null;
    /** The view each level was left with, the patch's own under null. */
    views: Map<string | null, LevelView>;

    /** Show the inside of this node, or the patch itself (null), however far away it is. */
    goToLevel: (nodeId: string | null) => void;
    enterNode: (nodeId: string) => void;
    exitToParent: () => void;
    exitToRoot: () => void;
    /** The nodes gone into, from the patch down to the level in view. */
    getCurrentPath: () => GraphNode[];
}

/** The nodes that hold `nodeId`, outermost first, itself last. */
export function pathTo(nodeId: string | null): GraphNode[] {
    const { nodes } = useGraphStore.getState();
    const path: GraphNode[] = [];
    let at = nodeId;
    while (at !== null) {
        const node = nodes.get(at);
        if (!node || path.includes(node)) break;
        path.unshift(node);
        at = node.parentId ?? null;
    }
    return path;
}

/** Everything on a level nobody has looked at yet, in view. */
function fitFresh(nodeId: string | null): void {
    const canvas = useCanvasStore.getState();
    const { width, height } = canvas.canvasRect;
    const nodes = useGraphStore.getState().getNodesAtLevel(nodeId);
    if (nodes.length === 0) {
        useCanvasStore.setState({ pan: { x: width / 2, y: height / 2 }, zoom: 1 });
        return;
    }
    const left = Math.min(...nodes.map((node) => node.position.x));
    const top = Math.min(...nodes.map((node) => node.position.y));
    const right = Math.max(...nodes.map((node) => node.position.x + getNodeDimensions(node).width));
    const bottom = Math.max(...nodes.map((node) => node.position.y + getNodeDimensions(node).height));
    canvas.fitToNodes({
        x: left, y: top, width: right - left, height: bottom - top, centerX: (left + right) / 2, centerY: (top + bottom) / 2,
    }, width, height);
}

export const useCanvasNavigationStore = create<CanvasNavigationState>((set, get) => ({
    currentViewNodeId: null,
    views: new Map(),

    goToLevel: (nodeId) => {
        const { currentViewNodeId: from, views } = get();
        if (nodeId === from) return;
        const graph = useGraphStore.getState();
        if (nodeId !== null && !graph.nodes.has(nodeId)) {
            console.error('Cannot enter node: node not found', nodeId);
            return;
        }
        graph.clearSelection();
        const kept = new Map(views);
        if (from === null || graph.nodes.has(from)) {
            const { pan, zoom } = useCanvasStore.getState();
            kept.set(from, { pan: { ...pan }, zoom });
        }
        // The level first, then its view: what listens to the level can still read the view being left.
        set({ currentViewNodeId: nodeId, views: kept });
        const view = kept.get(nodeId);
        if (view) useCanvasStore.setState({ pan: view.pan, zoom: view.zoom });
        else fitFresh(nodeId);
    },

    enterNode: (nodeId) => get().goToLevel(nodeId),

    exitToParent: () => {
        const at = get().currentViewNodeId;
        if (at !== null) get().goToLevel(useGraphStore.getState().nodes.get(at)?.parentId ?? null);
    },

    exitToRoot: () => get().goToLevel(null),

    getCurrentPath: () => pathTo(get().currentViewNodeId),
}));
