/**
 * W6-Z T4 — mounting a Library card is not an edit.
 *
 * `LibraryNode`'s auto-bind effect writes `libraryId` into `node.data` when a
 * project library already exists. `graphStore`'s `set` wrapper diffs EVERY graph
 * mutation and records a `setNodeData` verb, so that write — decided by the
 * environment, in an effect, before the player has touched anything — pushed an
 * undo entry. The player's next `Ctrl+Z`, reaching for the note or the cable
 * they just made, spent itself putting `libraryId` back to `undefined` and
 * changing nothing they could see. Undo belongs to the player.
 *
 * The fix is the smallest one that does not fork: `updateNodeData` grew an
 * OPT-IN `{ record: false }`, defaulting to recording, routed through the same
 * body and the same `rawSet` the recording wrapper already delegates to. This
 * file pins that a USER edit through the very same action still records, so the
 * hatch is an opt-in and not a blanket wrapper, and that a silent write still
 * lands. (The Library card's mount and the old engine's degraded-plugin flag,
 * the two writers it was made for, went with the old engine in C2.)
 */

import { beforeEach, describe, expect, it } from 'vitest';
import { useGraphStore } from '../../../store/graphStore';
import { useHistoryStore } from '../../../store/historyStore';
import type { NodeData } from '../../../engine/types';

beforeEach(() => {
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
});

describe('the escape hatch is opt-in, not a blanket wrapper', () => {
    it('records a plain updateNodeData — the player authoring is the default', () => {
        const id = useGraphStore.getState().addNode('speaker', { x: 0, y: 0 });
        useHistoryStore.getState().clear();

        useGraphStore.getState().updateNodeData<NodeData>(id, { volume: 0.4 });

        expect(useHistoryStore.getState().entries).toHaveLength(1);
        expect(useHistoryStore.getState().entries[0]!.verbs[0]).toMatchObject({
            domain: 'graph',
            verb: { kind: 'setNodeData', nodeId: id },
        });
    });

    it('still writes, persists and repaints when it is silent', () => {
        const id = useGraphStore.getState().addNode('speaker', { x: 0, y: 0 });
        useHistoryStore.getState().clear();
        const version = useGraphStore.getState().version;
        let notified = 0;
        const stop = useGraphStore.subscribe(() => { notified += 1; });

        useGraphStore.getState().updateNodeData<NodeData>(id, { volume: 0.4 }, { record: false });
        stop();

        // The write LANDS — silent is not a no-op…
        expect(
            (useGraphStore.getState().nodes.get(id)!.data as NodeData & { volume?: number }).volume,
        ).toBe(0.4);
        // …every subscriber still woke up (the card repaints, autosave sees the
        // version bump)…
        expect(notified).toBeGreaterThan(0);
        expect(useGraphStore.getState().version).toBe(version + 1);
        // …only the undo entry is missing.
        expect(useHistoryStore.getState().entries).toHaveLength(0);
    });

});
