/**
 * The graph the canvas shows: nodes and cables at every level, flat, and what
 * is chosen. The patch itself is the engine's: `core/coreGraph.ts` projects it
 * into this store and takes over every action that edits.
 */

import { create } from 'zustand';
import type { Connection, GraphNode, NodeType, PortDefinition, Position } from '../engine/types';
import { resolveNodeDefinition } from '../engine/registry';
import { useCanvasNavigationStore } from './canvasNavigationStore';
import { useHistoryStore } from './historyStore';

/** The size of a node's card, as its definition gives it: what places its sockets before it is drawn, and what a selection box takes. */
export function getNodeDimensions(node: GraphNode): { width: number; height: number } {
    const { dimensions } = resolveNodeDefinition(node);
    return { width: dimensions?.width ?? 200, height: dimensions?.height ?? 150 };
}

export interface NodeBounds {
    x: number;
    y: number;
    width: number;
    height: number;
    centerX: number;
    centerY: number;
}

// ============================================================================
// Store Interface
// ============================================================================

interface GraphStore {
    // State (all nodes/connections at all levels, flat)
    nodes: Map<string, GraphNode>;
    connections: Map<string, Connection>;
    rootNodeIds: string[];  // IDs of nodes where parentId === null
    selectedNodeIds: Set<string>;
    selectedConnectionIds: Set<string>;

    // Connection indices for O(1) lookup by node
    connectionsByNode: Map<string, Set<string>>;  // nodeId -> connectionIds

    // Version counter for efficient change detection (autosave)
    version: number;

    /*
     * The edits. With an engine attached they are `core/coreGraph.ts`'s: each is
     * asked of the engine and shows once the patch it answers is projected.
     * Without one they are {@link NO_ENGINE}.
     */

    // Node Actions
    addNode: (type: NodeType, position: Position, parentId?: string | null, initialData?: Record<string, unknown>) => string;
    removeNode: (nodeId: string) => void;
    updateNodePosition: (nodeId: string, position: Position) => void;
    /** `record: false` for a move the player did not make (`updateNodeData`). */
    moveNodes: (positions: Map<string, Position>, options?: { record?: boolean }) => void;
    /**
     * Merge `data` into a node's `data`.
     *
     * `options.record: false` performs the SAME write without a step of undo:
     * for a write the player did not make, or `Ctrl+Z` would spend itself on
     * bookkeeping instead of on their last edit. It is opt-in, never a wrapper:
     * a caller says "this was not the player" in the call, where a reader sees it.
     */
    updateNodeData: <T extends object>(nodeId: string, data: Partial<T>, options?: { record?: boolean }) => void;
    updateNodePorts: (nodeId: string, ports: PortDefinition[]) => void;
    renamePort: (nodeId: string, portId: string, name: string) => void;
    updateNodeType: (nodeId: string, type: NodeType) => void;
    setNodePluginId: (nodeId: string, pluginId: string | undefined) => void;

    // Connection Actions
    addConnection: (
        sourceNodeId: string,
        sourcePortId: string,
        targetNodeId: string,
        targetPortId: string,
        /** The cable this one takes the place of, in the same edit. */
        replacingConnectionId?: string,
    ) => string | null;
    reconnectConnection: (
        connectionId: string,
        sourceNodeId: string,
        sourcePortId: string,
        targetNodeId: string,
        targetPortId: string
    ) => string | null;
    removeConnection: (connectionId: string) => void;
    getConnectionsForNode: (nodeId: string) => Connection[];

    // Selection Actions
    selectNode: (nodeId: string, addToSelection?: boolean) => void;
    selectNodes: (nodeIds: string[]) => void;
    clearSelection: () => void;
    selectConnection: (connectionId: string) => void;
    selectNodesInRect: (rect: { x: number; y: number; width: number; height: number }) => void;

    // Bulk Actions
    deleteSelected: () => void;
    clearGraph: () => void;
    loadGraph: (nodes: GraphNode[], connections: Connection[]) => void;

    // Clipboard Actions
    copySelected: () => void;
    pasteClipboard: (position?: Position, sourceClipboard?: never) => void;
    duplicateSelected: () => void;

    // History Actions
    undo: () => void;
    redo: () => void;
    /** Begin a gesture: every edit until the {@link endGesture} that pairs with
     *  it is ONE step of undo. Nestable; an empty gesture is no step. */
    beginGesture: () => void;
    /** End a gesture started with {@link beginGesture}. */
    endGesture: () => void;

    // Getters
    getNode: (nodeId: string) => GraphNode | undefined;
    getNodesByType: (type: NodeType) => GraphNode[];
    getNodesBounds: () => NodeBounds | null;

    // Hierarchy traversal helpers (flat normalized structure)
    getNodeChildren: (nodeId: string) => GraphNode[];
    getRootNodes: () => GraphNode[];

    // Internal helper
    _rebuildConnectionIndex: (connections: Map<string, Connection>) => Map<string, Set<string>>;
    getNodesAtLevel: (parentId: string | null) => GraphNode[];  // null = root level
    getConnectionsAtLevel: (parentId: string | null) => Connection[];  // Connections between nodes at this level
}

// ============================================================================
// Store Implementation
// ============================================================================

/**
 * Rebuild connection index from connections Map
 * Called whenever connections change for O(1) lookup by node
 */
function rebuildConnectionIndex(connections: Map<string, Connection>): Map<string, Set<string>> {
    const index = new Map<string, Set<string>>();
    for (const [connId, conn] of connections) {
        // Add to source node's set
        const sourceSet = index.get(conn.sourceNodeId) ?? new Set();
        sourceSet.add(connId);
        index.set(conn.sourceNodeId, sourceSet);

        // Add to target node's set
        const targetSet = index.get(conn.targetNodeId) ?? new Set();
        targetSet.add(connId);
        index.set(conn.targetNodeId, targetSet);
    }
    return index;
}

const nothing = (): void => undefined;

/**
 * Every edit's answer while no engine is attached: before the page has reached
 * one, or when it never starts. There is no patch then, so there is nothing to
 * edit; the page says why it has no engine (`CoreStatusHost`).
 *
 * A gesture begun now opens nothing in the history either. Its end would go to
 * the engine's `endGesture`, attached meanwhile, and a step left open here
 * would keep undo from running for the rest of the set.
 */
const NO_ENGINE = {
    addNode: () => '',
    removeNode: nothing,
    updateNodePosition: nothing,
    moveNodes: nothing,
    updateNodeData: nothing,
    updateNodePorts: nothing,
    renamePort: nothing,
    updateNodeType: nothing,
    setNodePluginId: nothing,
    addConnection: () => null,
    reconnectConnection: () => null,
    removeConnection: nothing,
    deleteSelected: nothing,
    clearGraph: nothing,
    loadGraph: nothing,
    copySelected: nothing,
    pasteClipboard: nothing,
    duplicateSelected: nothing,
    beginGesture: nothing,
    endGesture: nothing,
} satisfies Partial<GraphStore>;

export const useGraphStore = create<GraphStore>()((set, get) => ({
    nodes: new Map(),
    connections: new Map(),
    connectionsByNode: new Map(),
    rootNodeIds: [],
    selectedNodeIds: new Set(),
    selectedConnectionIds: new Set(),
    version: 0,

    _rebuildConnectionIndex: rebuildConnectionIndex,

    ...NO_ENGINE,

    undo: () => useHistoryStore.getState().undo(),
    redo: () => useHistoryStore.getState().redo(),

    getConnectionsForNode: (nodeId) => {
        const state = get();
        // Use connection index for O(1) lookup
        const connectionIds = state.connectionsByNode.get(nodeId);
        if (!connectionIds || connectionIds.size === 0) return [];
        return Array.from(connectionIds)
            .map(id => state.connections.get(id))
            .filter((conn): conn is Connection => conn !== undefined);
    },

    // Selection Actions
    selectNode: (nodeId, addToSelection = false) => {
        set((state) => {
            const newSelectedNodes = addToSelection
                ? new Set(state.selectedNodeIds)
                : new Set<string>();
            if (addToSelection && newSelectedNodes.has(nodeId)) {
                newSelectedNodes.delete(nodeId);
            } else {
                newSelectedNodes.add(nodeId);
            }
            return {
                selectedNodeIds: newSelectedNodes,
                selectedConnectionIds: new Set()
            };
        });
    },

    selectNodes: (nodeIds) => {
        set({
            selectedNodeIds: new Set(nodeIds),
            selectedConnectionIds: new Set()
        });
    },

    clearSelection: () => {
        set({
            selectedNodeIds: new Set(),
            selectedConnectionIds: new Set()
        });
    },

    selectConnection: (connectionId) => {
        set({
            selectedNodeIds: new Set(),
            selectedConnectionIds: new Set([connectionId])
        });
    },

    // Select nodes within a rectangle (for box selection)
    // Only selects nodes that are FULLY contained within the selection box
    selectNodesInRect: (rect) => {
        const navStore = useCanvasNavigationStore.getState();
        const selectedIds: string[] = [];

        // Get nodes at the current viewing level using flat structure
        const currentViewNodeId = navStore.currentViewNodeId;
        const nodesToCheck = get().getNodesAtLevel(currentViewNodeId);

        nodesToCheck.forEach((node) => {
            const { width: nodeWidth, height: nodeHeight } = getNodeDimensions(node);

            // Calculate node bounds
            const nodeRight = node.position.x + nodeWidth;
            const nodeBottom = node.position.y + nodeHeight;
            const rectRight = rect.x + rect.width;
            const rectBottom = rect.y + rect.height;

            // Normalize rect (handle negative width/height from dragging)
            const minX = Math.min(rect.x, rectRight);
            const maxX = Math.max(rect.x, rectRight);
            const minY = Math.min(rect.y, rectBottom);
            const maxY = Math.max(rect.y, rectBottom);

            // Check if node is FULLY contained within selection rect
            if (node.position.x >= minX &&
                nodeRight <= maxX &&
                node.position.y >= minY &&
                nodeBottom <= maxY) {
                selectedIds.push(node.id);
            }
        });

        set({
            selectedNodeIds: new Set(selectedIds),
            selectedConnectionIds: new Set()
        });
    },

    // Getters
    getNode: (nodeId) => get().nodes.get(nodeId),

    getNodesByType: (type) => {
        return Array.from(get().nodes.values()).filter(node => node.type === type);
    },

    getNodesBounds: () => {
        const { nodes } = get();
        if (nodes.size === 0) return null;

        let minX = Infinity, minY = Infinity;
        let maxX = -Infinity, maxY = -Infinity;

        nodes.forEach(node => {
            const dims = getNodeDimensions(node);
            minX = Math.min(minX, node.position.x);
            minY = Math.min(minY, node.position.y);
            maxX = Math.max(maxX, node.position.x + dims.width);
            maxY = Math.max(maxY, node.position.y + dims.height);
        });

        return {
            x: minX,
            y: minY,
            width: maxX - minX,
            height: maxY - minY,
            centerX: (minX + maxX) / 2,
            centerY: (minY + maxY) / 2
        };
    },

    // Hierarchy traversal helpers (flat normalized structure)
    getNodeChildren: (nodeId) => {
        const state = get();
        const node = state.nodes.get(nodeId);
        if (!node?.childIds) return [];
        return node.childIds
            .map(id => state.nodes.get(id))
            .filter((n): n is GraphNode => n !== undefined);
    },

    getRootNodes: () => {
        const state = get();
        return state.rootNodeIds
            .map(id => state.nodes.get(id))
            .filter((n): n is GraphNode => n !== undefined);
    },

    getNodesAtLevel: (parentId) => {
        const state = get();
        if (parentId === null) {
            // Root level: return nodes with no parent
            return Array.from(state.nodes.values()).filter(n => n.parentId === null);
        } else {
            // Inside a node: return its children
            const parent = state.nodes.get(parentId);
            if (!parent?.childIds) return [];
            return parent.childIds
                .map(id => state.nodes.get(id))
                .filter((n): n is GraphNode => n !== undefined);
        }
    },

    getConnectionsAtLevel: (parentId) => {
        const state = get();
        const nodesAtLevel = get().getNodesAtLevel(parentId);
        const nodeIdsAtLevel = new Set(nodesAtLevel.map(n => n.id));

        // Return connections where both source and target are at this level
        return Array.from(state.connections.values()).filter(conn =>
            nodeIdsAtLevel.has(conn.sourceNodeId) && nodeIdsAtLevel.has(conn.targetNodeId)
        );
    }
}));
