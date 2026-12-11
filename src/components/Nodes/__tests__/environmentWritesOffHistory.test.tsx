/**
 * W6-SHIP Z4 — undo belongs to the player, on the card side of the seam.
 *
 * `graphStore`'s `set` wrapper diffs and records EVERY graph mutation that is not
 * a history replay. Being "outside begin/endGesture" was never a defence, and
 * three faceplate/effect paths were written in that belief and stated it in a
 * comment:
 *
 *  - Z4 `MIDINode` / `MiniLab3Node` — an effect re-propagates `deviceId` to the
 *    internal visual child on reload/late-connect. The parent write is a no-op to
 *    the diff (same value) but the CHILD it fans out to is not.
 *  - Z4 `midiStore` — plugging a controller in auto-connects a card that already
 *    exists. Nothing was authored; nothing may be undone.
 *
 * Each test is the same shape the review asked for: the write LANDS (silent is
 * not a no-op) and `history.entries.length` grows by ZERO.
 */

import { act, cleanup, render, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { useGraphStore } from '../../../store/graphStore';
import { useHistoryStore } from '../../../store/historyStore';
import type { MIDIInputNodeData } from '../../../engine/types';

const { MIDINode } = await import('../MIDINode');
const { useMIDIStore } = await import('../../../store/midiStore');

function resetGraph(): void {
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
}

/** The shared props every schematic faceplate is handed by `NodeWrapper`. */
function faceProps(nodeId: string) {
    return {
        node: useGraphStore.getState().nodes.get(nodeId)!,
        hasConnection: () => false,
        handleHeaderMouseDown: () => {},
        handleNodeMouseEnter: () => {},
        handleNodeMouseLeave: () => {},
        isSelected: false,
        isDragging: false,
        isHoveredWithConnections: false,
        incomingConnectionCount: 0,
        style: {},
    };
}

beforeEach(resetGraph);
afterEach(cleanup);

describe('Z4 — a MIDI card re-propagating its device to its child is not an edit', () => {
    it('reaches the internal visual child and grows the history by ZERO', async () => {
        const id = useGraphStore.getState().addNode('midi', { x: 0, y: 0 });
        const parent = useGraphStore.getState().nodes.get(id)!;
        const childId = parent.childIds[0];
        expect(childId, 'the midi card owns an internal visual child').toBeTruthy();
        // A saved project that carries the device on the PARENT only — exactly the
        // reload shape the effect exists to repair. Written straight into the map
        // rather than through `updateNodeData`, because that action ALSO fans the
        // device out to the child, which would make the effect's write a no-op and
        // the test blind to what it is pinning.
        useGraphStore.setState((state) => {
            const nodes = new Map(state.nodes);
            const node = nodes.get(id)!;
            nodes.set(id, { ...node, data: { ...node.data, deviceId: 'usb-controller-1' } });
            return { nodes, version: state.version + 1 };
        });
        expect(
            (useGraphStore.getState().nodes.get(childId!)!.data as MIDIInputNodeData).deviceId,
        ).not.toBe('usb-controller-1');
        useHistoryStore.getState().clear();

        render(<MIDINode {...faceProps(id)} />);

        // The child LEARNED the device…
        await waitFor(() =>
            expect(
                (useGraphStore.getState().nodes.get(childId!)!.data as MIDIInputNodeData).deviceId,
            ).toBe('usb-controller-1'));
        // …and a page reload cost the player no undo.
        expect(useHistoryStore.getState().entries).toHaveLength(0);
    });
});

describe('Z4 — plugging a controller in auto-connects its card off the undo history', () => {
    it('re-arms an existing card and grows the history by ZERO', () => {
        const id = useGraphStore.getState().addNode('midi', { x: 0, y: 0 });
        useGraphStore.getState().updateNodeData<MIDIInputNodeData>(id, {
            deviceId: 'usb-controller-1',
            isConnected: false,
        });
        useHistoryStore.getState().clear();

        act(() => {
            useMIDIStore.getState().handleDeviceConnected({
                id: 'usb-controller-1',
                name: 'Stage Controller',
                manufacturer: 'Acme',
                type: 'input',
                state: 'connected',
                connection: 'open',
            } as never);
        });

        // The card is armed again…
        expect(
            (useGraphStore.getState().nodes.get(id)!.data as MIDIInputNodeData).isConnected,
        ).toBe(true);
        // …and the bus event minted no undo entry.
        expect(useHistoryStore.getState().entries).toHaveLength(0);
    });
});

/**
 * W6-SHIP fix round, F11 — the three Z4 sites the first round reclassified but
 * never pinned.
 *
 * The report claimed `entries.length` "grows by zero on EACH path". It did not:
 * `MicrophoneNode`, `MiniLab3Node` and `MIDIIntegration`'s reconnect effect were
 * fixed in the product and asserted nowhere (the first and last went with the
 * old engine in C2), so the claim was broader than the
 * coverage. Three copies of a shape that already existed is a cheap way to make a
 * sentence true; leaving it was the kind of gap that turns a report into a story.
 */
describe('Z4 — the sites the first round fixed but did not pin', () => {
    it('MiniLab3Node: re-propagating the device to its child grows the history by ZERO', async () => {
        const id = useGraphStore.getState().addNode('minilab-3', { x: 0, y: 0 });
        const parent = useGraphStore.getState().nodes.get(id)!;
        const childId = parent.childIds[0];
        expect(childId, 'the MiniLab card owns an internal visual child').toBeTruthy();
        // Written straight into the map, for the same reason as the MIDINode case
        // above: `updateNodeData` would itself fan the device out to the child and
        // make the effect a no-op, leaving the test blind to what it is pinning.
        useGraphStore.setState((state) => {
            const nodes = new Map(state.nodes);
            const node = nodes.get(id)!;
            nodes.set(id, { ...node, data: { ...node.data, deviceId: 'minilab-usb' } });
            return { nodes, version: state.version + 1 };
        });
        useHistoryStore.getState().clear();

        const { MiniLab3Node } = await import('../MiniLab3Node');
        render(<MiniLab3Node {...faceProps(id)} />);

        await waitFor(() => expect(
            (useGraphStore.getState().nodes.get(childId!)!.data as MIDIInputNodeData).deviceId,
        ).toBe('minilab-usb'));
        expect(useHistoryStore.getState().entries).toHaveLength(0);
    });

});
