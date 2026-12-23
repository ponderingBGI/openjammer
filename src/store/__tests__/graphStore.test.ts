import { describe, it, expect, beforeEach, vi } from 'vitest';
import { getNodeDimensions, useGraphStore } from '../graphStore';
import { useHistoryStore } from '../historyStore';
import { useCanvasNavigationStore } from '../canvasNavigationStore';

describe('graphStore', () => {
    beforeEach(() => {
        // Reset store to initial state with ALL required fields
        useGraphStore.setState({
            nodes: new Map(),
            connections: new Map(),
            connectionsByNode: new Map(),
            rootNodeIds: [],
            selectedNodeIds: new Set(),
            selectedConnectionIds: new Set(),
            clipboard: null,
            version: 0,
        });
        useHistoryStore.getState().clear();
        useCanvasNavigationStore.setState({ currentViewNodeId: null, rootViewState: null, viewStates: new Map() });
        vi.clearAllMocks();
    });

    describe('node operations', () => {
        it('should add a node', () => {
            const { addNode, nodes } = useGraphStore.getState();

            addNode('instrument', { x: 100, y: 100 });

            expect(nodes.size).toBe(0); // State is stale, need to get fresh
            // The instrument node has internal children (instrument-visual, input-panel, output-panel)
            // so total nodes is greater than 1. Check root nodes instead.
            const rootNodes = useGraphStore.getState().getRootNodes();
            expect(rootNodes.length).toBe(1);
            expect(rootNodes[0].type).toBe('instrument');
        });

        it('should add loopers with a single output port', () => {
            useGraphStore.getState().addNode('looper', { x: 0, y: 0 });

            const looper = Array.from(useGraphStore.getState().nodes.values())
                .find(node => node.type === 'looper');

            expect(looper?.ports.map(port => port.id)).toEqual(['audio-in', 'audio-out']);
            expect(looper?.ports.filter(port => port.direction === 'output')).toHaveLength(1);
        });

        it('should generate unique node IDs', () => {
            const { addNode } = useGraphStore.getState();

            addNode('instrument', { x: 0, y: 0 });
            addNode('instrument', { x: 100, y: 100 });

            const nodes = useGraphStore.getState().nodes;
            const ids = Array.from(nodes.keys());

            expect(ids[0]).not.toBe(ids[1]);
        });

        it('should update node position', () => {
            const { addNode } = useGraphStore.getState();

            addNode('instrument', { x: 0, y: 0 });
            const nodeId = Array.from(useGraphStore.getState().nodes.keys())[0];

            useGraphStore.getState().updateNodePosition(nodeId, { x: 200, y: 300 });

            const node = useGraphStore.getState().nodes.get(nodeId);
            expect(node?.position).toEqual({ x: 200, y: 300 });
        });

        it('should delete selected nodes', () => {
            const { addNode } = useGraphStore.getState();

            addNode('instrument', { x: 0, y: 0 });
            const nodeId = Array.from(useGraphStore.getState().nodes.keys())[0];

            useGraphStore.getState().selectNode(nodeId, false);
            useGraphStore.getState().deleteSelected();

            expect(useGraphStore.getState().nodes.size).toBe(0);
        });
    });

    describe('selection', () => {
        it('should select a node', () => {
            const { addNode } = useGraphStore.getState();

            addNode('instrument', { x: 0, y: 0 });
            const nodeId = Array.from(useGraphStore.getState().nodes.keys())[0];

            useGraphStore.getState().selectNode(nodeId, false);

            expect(useGraphStore.getState().selectedNodeIds.has(nodeId)).toBe(true);
        });

        it('should support multi-select with additive flag', () => {
            const { addNode } = useGraphStore.getState();

            addNode('instrument', { x: 0, y: 0 });
            addNode('speaker', { x: 100, y: 100 });

            const nodes = useGraphStore.getState().nodes;
            const nodeIds = Array.from(nodes.keys());

            useGraphStore.getState().selectNode(nodeIds[0], false);
            useGraphStore.getState().selectNode(nodeIds[1], true); // Additive

            expect(useGraphStore.getState().selectedNodeIds.size).toBe(2);
        });

        it('should clear selection', () => {
            const { addNode } = useGraphStore.getState();

            addNode('instrument', { x: 0, y: 0 });
            const nodeId = Array.from(useGraphStore.getState().nodes.keys())[0];

            useGraphStore.getState().selectNode(nodeId, false);
            useGraphStore.getState().clearSelection();

            expect(useGraphStore.getState().selectedNodeIds.size).toBe(0);
        });
    });

    describe('connections', () => {
        it('should add a connection between nodes', () => {
            const { addNode } = useGraphStore.getState();

            addNode('keyboard', { x: 0, y: 0 });
            addNode('instrument', { x: 200, y: 0 });

            // Get internal connections count before adding external connection
            const initialConnections = useGraphStore.getState().connections.size;

            const nodes = Array.from(useGraphStore.getState().nodes.values());
            const keyboardNode = nodes.find(n => n.type === 'keyboard');
            const instrumentNode = nodes.find(n => n.type === 'instrument');

            if (keyboardNode && instrumentNode) {
                const outputPort = keyboardNode.ports.find(p => p.direction === 'output');
                const inputPort = instrumentNode.ports.find(p => p.direction === 'input');

                if (outputPort && inputPort) {
                    useGraphStore.getState().addConnection(
                        keyboardNode.id,
                        outputPort.id,
                        instrumentNode.id,
                        inputPort.id
                    );

                    // Should have at least one more connection than before
                    expect(useGraphStore.getState().connections.size).toBeGreaterThan(initialConnections);

                    // Verify connection exists between the root nodes
                    const rootConnections = useGraphStore.getState().getConnectionsAtLevel(null);
                    expect(rootConnections.length).toBeGreaterThanOrEqual(1);
                }
            }
        });

        it('should delete connections when deleting connected nodes', () => {
            const { addNode } = useGraphStore.getState();

            addNode('keyboard', { x: 0, y: 0 });
            addNode('instrument', { x: 200, y: 0 });

            const nodes = Array.from(useGraphStore.getState().nodes.values());
            const keyboardNode = nodes.find(n => n.type === 'keyboard');
            const instrumentNode = nodes.find(n => n.type === 'instrument');

            if (keyboardNode && instrumentNode) {
                const outputPort = keyboardNode.ports.find(p => p.direction === 'output');
                const inputPort = instrumentNode.ports.find(p => p.direction === 'input');

                if (outputPort && inputPort) {
                    useGraphStore.getState().addConnection(
                        keyboardNode.id,
                        outputPort.id,
                        instrumentNode.id,
                        inputPort.id
                    );

                    // Delete the keyboard node
                    useGraphStore.getState().selectNode(keyboardNode.id, false);
                    useGraphStore.getState().deleteSelected();

                    // Root-level connections should be gone (keyboard deleted)
                    const rootConnections = useGraphStore.getState().getConnectionsAtLevel(null);
                    const connectionsInvolvingKeyboard = rootConnections.filter(
                        c => c.sourceNodeId === keyboardNode.id || c.targetNodeId === keyboardNode.id
                    );
                    expect(connectionsInvolvingKeyboard.length).toBe(0);
                }
            }
        });
    });

    describe('undo/redo', () => {
        it('should undo node addition', () => {
            const { addNode } = useGraphStore.getState();

            addNode('instrument', { x: 0, y: 0 });
            // The instrument node has internal children, check root nodes instead
            expect(useGraphStore.getState().getRootNodes().length).toBe(1);

            useGraphStore.getState().undo();
            expect(useGraphStore.getState().getRootNodes().length).toBe(0);
        });

        it('should redo undone action', () => {
            const { addNode } = useGraphStore.getState();

            addNode('instrument', { x: 0, y: 0 });
            useGraphStore.getState().undo();
            expect(useGraphStore.getState().getRootNodes().length).toBe(0);

            useGraphStore.getState().redo();
            expect(useGraphStore.getState().getRootNodes().length).toBe(1);
        });

        it('should not undo when at beginning of history', () => {
            // Fresh state, nothing to undo
            const initialSize = useGraphStore.getState().nodes.size;
            useGraphStore.getState().undo();
            expect(useGraphStore.getState().nodes.size).toBe(initialSize);
        });

        it('should not redo when at end of history', () => {
            const { addNode } = useGraphStore.getState();

            addNode('instrument', { x: 0, y: 0 });
            const currentSize = useGraphStore.getState().nodes.size;

            useGraphStore.getState().redo(); // Should do nothing
            expect(useGraphStore.getState().nodes.size).toBe(currentSize);
        });
    });

    describe('gesture-bracketed undo (REV-1)', () => {
        function addSpeaker(): string {
            useGraphStore.getState().addNode('speaker', { x: 0, y: 0 });
            const roots = useGraphStore.getState().getRootNodes();
            return roots[roots.length - 1].id;
        }
        const volOf = (id: string) =>
            (useGraphStore.getState().getNode(id)!.data as { volume: number }).volume;

        it('a param mutation outside a gesture is one unified history entry', () => {
            const id = addSpeaker();
            const idx = useHistoryStore.getState().cursor;
            useGraphStore.getState().updateNodeData(id, { volume: 0.5 });
            // The data changed...
            expect(volOf(id)).toBe(0.5);
            expect(useHistoryStore.getState().cursor).toBe(idx + 1);
        });

        it('a gesture brackets multiple mutations into ONE undo entry', () => {
            const id = addSpeaker();
            const before = volOf(id);
            const idx = useHistoryStore.getState().cursor;

            const s = useGraphStore.getState();
            s.beginGesture();
            s.updateNodeData(id, { volume: 0.3 });
            s.updateNodeData(id, { volume: 0.7 });
            s.endGesture();

            // Exactly one snapshot (deferred to the first mutation in the gesture).
            expect(useHistoryStore.getState().cursor).toBe(idx + 1);
            expect(volOf(id)).toBe(0.7);

            // ONE undo reverts the WHOLE gesture to the pre-gesture value.
            useGraphStore.getState().undo();
            expect(volOf(id)).toBe(before);
        });

        it('an empty gesture creates no history entry', () => {
            addSpeaker();
            const idx = useHistoryStore.getState().cursor;
            const s = useGraphStore.getState();
            s.beginGesture();
            s.endGesture();
            expect(useHistoryStore.getState().cursor).toBe(idx);
        });

        it('nested gestures coalesce into a single undo entry', () => {
            const id = addSpeaker();
            const before = volOf(id);
            const idx = useHistoryStore.getState().cursor;
            const s = useGraphStore.getState();
            s.beginGesture();
            s.beginGesture();
            s.updateNodeData(id, { volume: 0.1 });
            s.updateNodeData(id, { volume: 0.2 });
            s.endGesture();
            s.endGesture();
            expect(useHistoryStore.getState().cursor).toBe(idx + 1);
            useGraphStore.getState().undo();
            expect(volOf(id)).toBe(before);
        });
    });

    describe('canvas reliability verbs', () => {
        it('does not confuse the width DSP parameter with pixel geometry', () => {
            const id = useGraphStore.getState().addNode('width', { x: 0, y: 0 });
            const node = useGraphStore.getState().nodes.get(id)!;

            expect(node.data.width).toBe(1);
            expect(getNodeDimensions(node).width).toBeGreaterThan(100);
        });

        it('uses persisted dimensions only for the resizable library node', () => {
            const id = useGraphStore.getState().addNode('library', { x: 0, y: 0 });
            useGraphStore.getState().updateNodeData(id, { width: 612, height: 455 });

            expect(getNodeDimensions(useGraphStore.getState().nodes.get(id)!)).toEqual({
                width: 612,
                height: 455,
            });
        });

        it('falls back for an unknown plugin node without throwing', () => {
            const unknown = {
                id: 'plugin-node', type: 'future-plugin', category: 'effects',
                position: { x: 0, y: 0 }, data: {}, ports: [], parentId: null,
                childIds: [], specialNodes: [],
            } as unknown as Parameters<typeof getNodeDimensions>[0];

            expect(() => getNodeDimensions(unknown)).not.toThrow();
            expect(getNodeDimensions(unknown)).toEqual({ width: 160, height: 100 });
        });

        it('moves a selected group in one store publication', () => {
            const firstId = useGraphStore.getState().addNode('speaker', { x: 0, y: 0 });
            const secondId = useGraphStore.getState().addNode('speaker', { x: 100, y: 0 });
            let publications = 0;
            const unsubscribe = useGraphStore.subscribe(() => { publications += 1; });

            useGraphStore.getState().moveNodes(new Map([
                [firstId, { x: 20, y: 30 }],
                [secondId, { x: 120, y: 30 }],
            ]));
            unsubscribe();

            expect(publications).toBe(1);
            expect(useGraphStore.getState().nodes.get(firstId)?.position).toEqual({ x: 20, y: 30 });
            expect(useGraphStore.getState().nodes.get(secondId)?.position).toEqual({ x: 120, y: 30 });
        });

        it('rejects a reconnect without touching the original cable', () => {
            const store = useGraphStore.getState();
            const keyboardId = store.addNode('keyboard', { x: 0, y: 0 });
            const instrumentNodeId = store.addNode('instrument', { x: 200, y: 0 });
            const keyboard = useGraphStore.getState().nodes.get(keyboardId)!;
            const instrument = useGraphStore.getState().nodes.get(instrumentNodeId)!;
            const source = keyboard.ports.find(port => port.direction === 'output')!;
            const target = instrument.ports.find(port => port.direction === 'input')!;
            const originalId = useGraphStore.getState().addConnection(keyboardId, source.id, instrumentNodeId, target.id)!;
            const connectionCount = useGraphStore.getState().connections.size;

            const rejected = useGraphStore.getState().reconnectConnection(
                originalId,
                keyboardId,
                source.id,
                instrumentNodeId,
                instrument.ports.find(port => port.direction === 'output')!.id,
            );

            expect(rejected).toBeNull();
            expect(useGraphStore.getState().connections.has(originalId)).toBe(true);
            expect(useGraphStore.getState().connections).toHaveLength(connectionCount);
            expect(useHistoryStore.getState().open).toBeNull();
        });

        it('closes reconnect history when connection creation throws', () => {
            const store = useGraphStore.getState();
            const keyboardId = store.addNode('keyboard', { x: 0, y: 0 });
            const instrumentNodeId = store.addNode('instrument', { x: 200, y: 0 });
            const keyboard = useGraphStore.getState().nodes.get(keyboardId)!;
            const instrument = useGraphStore.getState().nodes.get(instrumentNodeId)!;
            const source = keyboard.ports.find(port => port.direction === 'output')!;
            const target = instrument.ports.find(port => port.direction === 'input')!;
            const originalId = store.addConnection(keyboardId, source.id, instrumentNodeId, target.id)!;
            const originalAdd = useGraphStore.getState().addConnection;
            useGraphStore.setState({ addConnection: () => { throw new Error('plugin expansion failed'); } });

            try {
                expect(() => useGraphStore.getState().reconnectConnection(
                    originalId, keyboardId, source.id, instrumentNodeId, target.id + '-other',
                )).toThrow('plugin expansion failed');
                expect(useHistoryStore.getState().open).toBeNull();
                expect(useGraphStore.getState().connections.has(originalId)).toBe(true);
            } finally {
                useGraphStore.setState({ addConnection: originalAdd });
            }
        });

        it('reconnects an audio source end in one atomic store update without losing the cable', () => {
            const store = useGraphStore.getState();
            const firstId = store.addNode('instrument', { x: 0, y: 0 });
            const secondId = store.addNode('instrument', { x: 200, y: 0 });
            const speakerId = store.addNode('speaker', { x: 400, y: 0 });
            const first = useGraphStore.getState().nodes.get(firstId)!;
            const second = useGraphStore.getState().nodes.get(secondId)!;
            const speaker = useGraphStore.getState().nodes.get(speakerId)!;
            const firstOut = first.ports.find(port => port.direction === 'output' && port.type === 'audio')!;
            const secondOut = second.ports.find(port => port.direction === 'output' && port.type === 'audio')!;
            const input = speaker.ports.find(port => port.direction === 'input')!;
            const originalId = store.addConnection(firstId, firstOut.id, speakerId, input.id)!;
            const observed: string[][] = [];
            const unsubscribe = useGraphStore.subscribe(state => {
                observed.push(Array.from(state.connections.keys()));
            });

            const replacementId = useGraphStore.getState().reconnectConnection(
                originalId, secondId, secondOut.id, speakerId, input.id,
            )!;
            unsubscribe();

            expect(observed).toHaveLength(1);
            expect(observed[0]).toContain(replacementId);
            expect(observed[0]).not.toContain(originalId);
        });

        it('treats a same-port reconnect as a no-op with no history entry', () => {
            const store = useGraphStore.getState();
            const keyboardId = store.addNode('keyboard', { x: 0, y: 0 });
            const instrumentNodeId = store.addNode('instrument', { x: 200, y: 0 });
            const keyboard = useGraphStore.getState().nodes.get(keyboardId)!;
            const instrument = useGraphStore.getState().nodes.get(instrumentNodeId)!;
            const source = keyboard.ports.find(port => port.direction === 'output')!;
            const target = instrument.ports.find(port => port.direction === 'input')!;
            const originalId = store.addConnection(keyboardId, source.id, instrumentNodeId, target.id)!;
            const original = useGraphStore.getState().connections.get(originalId)!;
            const cursor = useHistoryStore.getState().cursor;

            expect(store.reconnectConnection(
                originalId,
                original.sourceNodeId,
                original.sourcePortId,
                original.targetNodeId,
                original.targetPortId,
            )).toBe(originalId);
            expect(useHistoryStore.getState().cursor).toBe(cursor);
            expect(useHistoryStore.getState().open).toBeNull();
        });

        it('reconnects as one undoable graph gesture', () => {
            const store = useGraphStore.getState();
            const keyboardId = store.addNode('keyboard', { x: 0, y: 0 });
            const firstId = store.addNode('instrument', { x: 200, y: 0 });
            const secondId = store.addNode('instrument', { x: 400, y: 0 });
            const keyboard = useGraphStore.getState().nodes.get(keyboardId)!;
            const first = useGraphStore.getState().nodes.get(firstId)!;
            const second = useGraphStore.getState().nodes.get(secondId)!;
            const sourceId = keyboard.ports.find(port => port.direction === 'output')!.id;
            const originalId = useGraphStore.getState().addConnection(
                keyboardId, sourceId, firstId, first.ports.find(port => port.direction === 'input')!.id,
            )!;

            const replacementId = useGraphStore.getState().reconnectConnection(
                originalId,
                keyboardId,
                sourceId,
                secondId,
                second.ports.find(port => port.direction === 'input')!.id,
            )!;
            expect(replacementId).not.toBe(originalId);
            expect(useGraphStore.getState().connections.has(originalId)).toBe(false);

            useGraphStore.getState().undo();
            expect(useGraphStore.getState().connections.has(originalId)).toBe(true);
            expect(useGraphStore.getState().connections.has(replacementId)).toBe(false);
        });

        it('deep-clones a selected container subtree and remaps hierarchy ids', () => {
            const store = useGraphStore.getState();
            const containerId = store.addNode('container', { x: 0, y: 0 });
            const childId = store.addNode('speaker', { x: 20, y: 20 }, containerId);
            store.selectNode(containerId);
            store.copySelected();
            store.pasteClipboard();

            const pastedRootId = Array.from(useGraphStore.getState().selectedNodeIds)
                .find(id => useGraphStore.getState().nodes.get(id)?.parentId === null)!;
            const pastedRoot = useGraphStore.getState().nodes.get(pastedRootId)!;
            expect(pastedRootId).not.toBe(containerId);
            const pastedSpeakerId = pastedRoot.childIds.find(
                id => useGraphStore.getState().nodes.get(id)?.type === 'speaker',
            )!;
            expect(pastedSpeakerId).not.toBe(childId);
            expect(useGraphStore.getState().nodes.get(pastedSpeakerId)?.parentId).toBe(pastedRootId);
        });

        it('duplicates selected nodes without changing the clipboard', () => {
            const store = useGraphStore.getState();
            const clipboardNode = store.addNode('speaker', { x: 0, y: 0 });
            store.selectNode(clipboardNode);
            store.copySelected();
            const clipboard = useGraphStore.getState().clipboard;
            const selectedNode = store.addNode('instrument', { x: 200, y: 0 });
            store.selectNode(selectedNode);
            const observedClipboards: unknown[] = [];
            const unsubscribe = useGraphStore.subscribe((state) => observedClipboards.push(state.clipboard));

            useGraphStore.getState().duplicateSelected();
            unsubscribe();

            expect(useGraphStore.getState().clipboard).toBe(clipboard);
            expect(observedClipboards.every((value) => value === clipboard)).toBe(true);
            expect(Array.from(useGraphStore.getState().selectedNodeIds).some(
                (id) => useGraphStore.getState().nodes.get(id)?.type === 'instrument',
            )).toBe(true);
        });

        it('pastes roots into the current container and drops references to uncloned children', () => {
            const store = useGraphStore.getState();
            const destinationId = store.addNode('container', { x: 0, y: 0 });
            const sourceId = store.addNode('container', { x: 300, y: 0 });
            const childId = store.addNode('speaker', { x: 20, y: 20 }, sourceId);
            const source = useGraphStore.getState().nodes.get(sourceId)!;
            useGraphStore.setState({
                nodes: new Map(useGraphStore.getState().nodes).set(sourceId, {
                    ...source, childIds: [...source.childIds, 'external-not-copied'],
                }),
            });
            store.selectNode(sourceId);
            store.copySelected();
            useCanvasNavigationStore.setState({ currentViewNodeId: destinationId });

            useGraphStore.getState().pasteClipboard();

            const pastedRootId = Array.from(useGraphStore.getState().selectedNodeIds)
                .find((id) => useGraphStore.getState().nodes.get(id)?.type === 'container')!;
            const pastedRoot = useGraphStore.getState().nodes.get(pastedRootId)!;
            expect(pastedRoot.parentId).toBe(destinationId);
            expect(useGraphStore.getState().nodes.get(destinationId)?.childIds).toContain(pastedRootId);
            expect(pastedRoot.childIds).not.toContain('external-not-copied');
            const pastedSpeakerId = pastedRoot.childIds.find(
                (id) => useGraphStore.getState().nodes.get(id)?.type === 'speaker',
            );
            expect(pastedSpeakerId).toBeTruthy();
            expect(pastedSpeakerId).not.toBe(childId);
        });
    });
});
