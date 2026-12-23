/**
 * What the graph store does itself: choosing, sizes and levels, and its answer
 * to an edit while no engine is attached. What an edit does on an engine is in
 * `core/__tests__/storeGestures.test.ts`.
 */

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { closePatch, GROUP, openPatch, settled, shown, showPatch } from '../../core/__tests__/corePatch';
import { useCanvasNavigationStore } from '../canvasNavigationStore';
import { getNodeDimensions, useGraphStore } from '../graphStore';
import { useHistoryStore } from '../historyStore';
import { useLibraryStore } from '../libraryStore';
import { recordLibraryEdit } from '../libraryVerbs';

const store = () => useGraphStore.getState();
const history = () => useHistoryStore.getState();
const chosen = () => [...store().selectedNodeIds].sort();
const ids = (nodes: Array<{ id: string }>) => nodes.map((node) => node.id).sort();

beforeEach(closePatch);
afterEach(closePatch);

describe('choosing', () => {
    beforeEach(() => showPatch([
        'node fx audio.filter', 'node out audio.out', 'node group group.1', 'wire fx.audio -> out.audio',
        'layout node fx place x=0 y=0', 'layout node out place x=1000 y=0', 'layout node group place x=2000 y=0',
    ], [GROUP]));

    it('chooses one card, adds and takes away with the flag, and lets go of all', () => {
        store().selectNode('fx');
        store().selectNode('out');
        expect(chosen()).toEqual(['out']);
        store().selectNode('fx', true);
        expect(chosen()).toEqual(['fx', 'out']);
        store().selectNode('out', true);
        expect(chosen()).toEqual(['fx']);
        store().clearSelection();
        expect(chosen()).toEqual([]);
    });

    it('holds cards or a cable, never both, and is no step of undo', () => {
        store().selectNodes(['fx', 'out']);
        store().selectConnection('out.audio');
        expect([chosen(), [...store().selectedConnectionIds]]).toEqual([[], ['out.audio']]);
        store().selectNodes(['fx']);
        expect(store().selectedConnectionIds.size).toBe(0);
        expect(history().entries).toHaveLength(0);
    });

    it('takes with a box what it touches, by the size it is drawn at, dragged either way, at the level shown', () => {
        const { width, height } = getNodeDimensions(shown('fx'));
        store().selectNodesInRect({ x: -1, y: -1, width: width + 2, height: height + 2 });
        expect(chosen()).toEqual(['fx']);
        store().selectNodesInRect({ x: width + 1, y: height + 1, width: -width - 2, height: -height - 2 });
        expect(chosen()).toEqual(['fx']);
        store().selectNodesInRect({ x: -20, y: -20, width: 30, height: 30 });
        expect(chosen()).toEqual(['fx']);
        store().selectNodesInRect({ x: -20, y: -20, width: 10, height: 10 });
        expect(chosen()).toEqual([]);
        // A resting card is smaller than what an open one is thought to take.
        store().selectNodesInRect({ x: 20, y: 60, width: 5, height: 5 }, () => ({ width: 50, height: 50 }));
        expect(chosen()).toEqual([]);
        useCanvasNavigationStore.setState({ currentViewNodeId: 'group' });
        store().selectNodesInRect({ x: 90, y: 90, width: 1000, height: 1000 });
        expect(chosen()).toContain('group/lp');
        expect(chosen()).not.toContain('fx');
    });
});

describe('sizes and levels', () => {
    it('does not take the width a card turns for the width it has', () => {
        showPatch(['node wide audio.width width=1']);
        expect(shown('wide').data.width).toBe(1);
        expect(getNodeDimensions(shown('wide')).width).toBeGreaterThan(100);
    });

    it('has a size for a node of a kind nobody knows', () => {
        showPatch(['node gone clap.com.acme.verb']);
        const { width, height } = getNodeDimensions(shown('gone'));
        expect(width).toBeGreaterThan(0);
        expect(height).toBeGreaterThan(0);
        const unknown = { id: 'x', type: 'future-plugin', category: 'effects', position: { x: 0, y: 0 }, data: {}, ports: [], parentId: null, childIds: [] } as unknown as Parameters<typeof getNodeDimensions>[0];
        expect(getNodeDimensions(unknown)).toEqual({ width: 160, height: 100 });
    });

    it('gives the cards and the cables of one level, and the cables of one card', () => {
        showPatch(['node fx audio.filter', 'node group group.1', 'wire fx.audio -> group.audio'], [GROUP]);
        expect(ids(store().getNodesAtLevel(null))).toEqual(['fx', 'group']);
        expect(ids(store().getNodesAtLevel('group'))).toEqual(['group/:inputs', 'group/:outputs', 'group/lp']);
        expect(ids(store().getConnectionsAtLevel(null))).toEqual(['group.audio']);
        expect(store().getConnectionsAtLevel('group').every((wire) => wire.sourceNodeId.startsWith('group/'))).toBe(true);
        expect(ids(store().getConnectionsForNode('fx'))).toEqual(['group.audio']);
        expect(store().getConnectionsForNode('nobody')).toEqual([]);
    });

    it('measures the ground its cards cover', () => {
        expect(store().getNodesBounds()).toBeNull();
        showPatch(['node a audio.filter', 'node b audio.filter', 'layout node a place x=-50 y=10', 'layout node b place x=400 y=300']);
        const { width, height } = getNodeDimensions(shown('b'));
        expect(store().getNodesBounds()).toMatchObject({ x: -50, y: 10, width: 450 + width, height: 290 + height });
    });
});

describe('before an engine is attached', () => {
    /** Every edit a hand could ask for. */
    const editAll = () => {
        store().beginGesture();
        const made = [store().addNode('container', { x: 0, y: 0 }), store().addConnection('a', 'audio:out', 'b', 'audio'), store().reconnectConnection('b.audio', 'a', 'audio:out', 'c', 'audio')];
        store().moveNodes(new Map([['a', { x: 9, y: 9 }]]));
        store().updateNodeData('a', { volume: 1 });
        store().renamePort('a', 'audio', 'sound');
        store().updateNodeType('a', 'subtract');
        store().removeConnection('b.audio');
        store().copySelected();
        store().pasteClipboard();
        store().duplicateSelected();
        store().deleteSelected();
        store().endGesture();
        return made;
    };

    it('an edit makes nothing, says so to who asked, and is no step of undo', () => {
        expect(editAll()).toEqual(['', null, null]);
        expect([store().nodes.size, store().connections.size, history().entries.length]).toEqual([0, 0, 0]);
        expect(history().open).toBeNull();
        store().undo();
        store().redo();
        expect(history().cursor).toBe(0);
    });

    it('the library is edited and undone all the same, each edit its own step', () => {
        useLibraryStore.setState({ allTags: [] });
        const tag = (...tags: string[]) => recordLibraryEdit('Tag', () => useLibraryStore.setState({ allTags: tags }));
        tag('drums');
        store().beginGesture();
        tag('drums', 'bass');
        store().endGesture();
        expect(history().entries).toHaveLength(2);
        store().undo();
        expect(useLibraryStore.getState().allTags).toEqual(['drums']);
        store().redo();
        expect(useLibraryStore.getState().allTags).toEqual(['drums', 'bass']);
        useLibraryStore.setState({ allTags: [] });
    });

    it('a gesture begun then and ended on the engine does not keep undo from running', async () => {
        const begun = store().beginGesture;
        await openPatch(['node out audio.out volume=0.8']);
        begun();
        store().endGesture();
        store().updateNodeData('out', { volume: 0.5 });
        await settled();
        expect(history().open).toBeNull();
        expect(history().cursor).toBe(1);
        store().undo();
        await settled();
        expect((shown('out').data as { volume: number }).volume).toBe(0.8);
    });

    it('is so again after the engine is let go, with nothing left on the canvas', async () => {
        const { binding } = await openPatch(['node out audio.out']);
        store().beginGesture();
        store().updateNodeData('out', { volume: 0.5 });
        binding.detach();
        store().endGesture();
        expect(history().open).toBeNull();
        expect(store().nodes.size).toBe(0);
        expect(editAll()).toEqual(['', null, null]);
        expect(store().nodes.size).toBe(0);
    });
});
