/**
 * A bundle in hand on the canvas (`docs/bundled-cables.md`) is one gesture
 * that ends in one edit or none: it does not also land a cable armed before
 * it, Escape puts it down without leaving the level, and a window that loses
 * focus (or a canvas that goes away) does not keep it for a later release.
 */

import { act, fireEvent, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NodeCanvas } from '../NodeCanvas';
import { useBundleDrag } from '../bundleDrag';
import { LiveAnnouncer } from '../../../a11y/LiveAnnouncer';
import { resolveKeydown } from '../../../keymap/arbiter';
import { useCanvasNavigationStore } from '../../../store/canvasNavigationStore';
import { useCanvasStore } from '../../../store/canvasStore';
import { useGraphStore } from '../../../store/graphStore';
import { useHistoryStore } from '../../../store/historyStore';

vi.mock('../../../audio/executor', () => ({
    getExecutor: () => ({ subscribeSignalLevels: () => () => {} }),
}));

class ResizeObserverStub {
    observe() {}
    unobserve() {}
    disconnect() {}
}

const socket = (nodeId: string, portId: string) =>
    document.querySelector<HTMLElement>(`.oj-port[data-node-id="${nodeId}"][data-port-id="${portId}"]`)!;

const pick = (source: string) =>
    act(() => useBundleDrag.getState().pick({ source, outputs: ['row1', 'row2'], wires: [], from: [] }, 'control', { x: 10, y: 10 }));

describe('a bundle in hand', () => {
    beforeEach(() => {
        vi.stubGlobal('ResizeObserver', ResizeObserverStub);
        useGraphStore.setState({
            nodes: new Map(), connections: new Map(), connectionsByNode: new Map(),
            rootNodeIds: [], selectedNodeIds: new Set(), selectedConnectionIds: new Set(),
            clipboard: null, version: 0,
        });
        useHistoryStore.getState().clear();
        useCanvasStore.getState().resetView();
        useCanvasStore.setState({ isConnecting: false, connectingFrom: null, pendingDisconnect: null });
        useCanvasNavigationStore.setState({ currentViewNodeId: null });
        useBundleDrag.getState().clear();
    });

    afterEach(() => {
        Reflect.deleteProperty(document, 'elementFromPoint');
        window.removeEventListener('keydown', resolveKeydown);
        useBundleDrag.getState().clear();
        useCanvasNavigationStore.setState({ currentViewNodeId: null });
        vi.unstubAllGlobals();
    });

    it('drops a cable armed before it, so one release cannot land both', () => {
        const graph = useGraphStore.getState();
        const aId = graph.addNode('effect', { x: 0, y: 0 });
        const bId = graph.addNode('effect', { x: 400, y: 0 });
        render(<><NodeCanvas /><LiveAnnouncer /></>);
        const aOut = useGraphStore.getState().nodes.get(aId)!.ports.find((p) => p.direction === 'output')!;
        const bIn = useGraphStore.getState().nodes.get(bId)!.ports.find((p) => p.direction === 'input')!;

        // Armed from the keyboard, as Enter on a socket does.
        act(() => { socket(aId, aOut.id).focus(); });
        act(() => fireEvent.keyDown(socket(aId, aOut.id), { key: 'Enter' }));
        expect(useCanvasStore.getState().isConnecting).toBe(true);

        // Then a bundle picked up and let go on the other card's input.
        pick(aId);
        expect(useCanvasStore.getState().isConnecting).toBe(false);
        // jsdom lays nothing out: the point of the release is that input.
        document.elementFromPoint = () => socket(bId, bIn.id);
        act(() => { fireEvent.mouseUp(socket(bId, bIn.id), { clientX: 400, clientY: 20 }); });
        expect(useBundleDrag.getState().bundle).toBeNull();
        expect(useGraphStore.getState().connections.size).toBe(0);
    });

    it('is put down by Escape, and Escape does nothing else: the level stays', () => {
        const graph = useGraphStore.getState();
        const groupId = graph.addNode('effect', { x: 0, y: 0 });
        useCanvasNavigationStore.setState({ currentViewNodeId: groupId });
        render(<NodeCanvas />);
        // The app's key arbiter listens on the window, set up after the canvas (a parent's effect runs after its child's).
        window.addEventListener('keydown', resolveKeydown);

        pick('keys');
        act(() => { fireEvent.keyDown(document.body, { key: 'Escape' }); });
        expect(useBundleDrag.getState().bundle).toBeNull();
        expect(useCanvasNavigationStore.getState().currentViewNodeId).toBe(groupId);

        // With nothing in hand, Escape is the ladder again: out of the level.
        act(() => { fireEvent.keyDown(document.body, { key: 'Escape' }); });
        expect(useCanvasNavigationStore.getState().currentViewNodeId).toBeNull();
    });

    it('is put down when the window loses focus, so a later release drops nothing', () => {
        render(<NodeCanvas />);
        pick('keys');
        act(() => { window.dispatchEvent(new Event('blur')); });
        expect(useBundleDrag.getState().bundle).toBeNull();
    });

    it('is put down when the canvas goes away', () => {
        const view = render(<NodeCanvas />);
        pick('keys');
        view.unmount();
        expect(useBundleDrag.getState().bundle).toBeNull();
    });
});
