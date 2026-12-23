/**
 * W6-T / F2 — §4's level grammar is reachable on the canvas in every mode.
 *
 * `E` goes in, `Q` comes out. Both used to sit inside a `currentMode === 1`
 * gate, so in a keyboard mode the arrangement was unreachable by key. They win
 * when they have somewhere to go; when they do not, a keyboard mode leaves the
 * key alone (`core/coreKeys.ts` plays the notes), so the canvas must not take it.
 */

import { act, cleanup, render } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { NodeCanvas } from '../Canvas/NodeCanvas';
import { useAudioStore } from '../../store/audioStore';
import { useCanvasNavigationStore } from '../../store/canvasNavigationStore';
import { useGraphStore } from '../../store/graphStore';
import { useHistoryStore } from '../../store/historyStore';
import { useUiViewStore } from '../../store/uiViewStore';
import { resolveKeydown } from '../../keymap/arbiter';
import { CORE_KIND_KEY } from '../../core/nodeKeys';

beforeAll(() => {
    class TestResizeObserver {
        observe() {}
        unobserve() {}
        disconnect() {}
    }
    vi.stubGlobal('ResizeObserver', TestResizeObserver);
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
});

afterEach(cleanup);

/** Press a key; whether the canvas took it. */
function press(key: string): boolean {
    // A real keydown is cancelable: `preventDefault` on anything else is a no-op.
    const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true });
    act(() => { resolveKeydown(event); });
    return event.defaultPrevented;
}

/** A node of a track (`timeline.track`): the way from the patch into the song. */
function addTrackNode(): string {
    let id = '';
    act(() => {
        id = useGraphStore.getState().addNode('speaker', { x: 0, y: 0 });
        const nodes = new Map(useGraphStore.getState().nodes);
        const node = nodes.get(id)!;
        nodes.set(id, { ...node, data: { ...node.data, [CORE_KIND_KEY]: 'timeline.track' } });
        useGraphStore.setState({ nodes });
    });
    return id;
}

describe('W6-T F2 — canvas level grammar in every mode', () => {
    beforeEach(() => {
        localStorage.clear();
        useGraphStore.setState({
            nodes: new Map(), connections: new Map(), connectionsByNode: new Map(),
            rootNodeIds: [], selectedNodeIds: new Set(), selectedConnectionIds: new Set(),
            clipboard: null, version: 0,
        });
        useHistoryStore.getState().clear();
        useCanvasNavigationStore.setState({ currentViewNodeId: null, rootViewState: null, viewStates: new Map() });
        useUiViewStore.getState().setSurface('canvas');
        useAudioStore.setState({ currentMode: 2 });
    });

    it('E over a track\'s timeline.track node opens the arrangement, even in a keyboard mode', () => {
        render(<NodeCanvas />);
        const trackId = addTrackNode();
        act(() => { useGraphStore.getState().selectNodes([trackId]); });

        expect(press('e')).toBe(true);
        expect(useUiViewStore.getState().surface).toBe('arrangement');
    });

    it('E with nothing selected is left alone in a keyboard mode', () => {
        render(<NodeCanvas />);
        addTrackNode();
        act(() => { useGraphStore.getState().clearSelection(); });

        expect(press('e')).toBe(false);
        expect(useUiViewStore.getState().surface, 'nothing to enter, so nothing moves').toBe('canvas');
    });

    it('Q at the root is left alone, and Q inside a node exits the level', () => {
        render(<NodeCanvas />);
        expect(press('q'), 'at the root there is nowhere to go').toBe(false);

        act(() => { useCanvasNavigationStore.setState({ currentViewNodeId: 'container-1' }); });
        expect(press('q')).toBe(true);
        expect(useCanvasNavigationStore.getState().currentViewNodeId, 'inside a node Q comes back out').toBeNull();
    });

    it('a node with nothing to enter leaves the key alone', () => {
        render(<NodeCanvas />);
        // A speaker has no inner canvas: `E` must not be spent on a flash.
        let speakerId = '';
        act(() => { speakerId = useGraphStore.getState().addNode('speaker', { x: 0, y: 0 }); });
        act(() => { useGraphStore.getState().selectNodes([speakerId]); });

        expect(press('e')).toBe(false);
        expect(useUiViewStore.getState().surface).toBe('canvas');
    });

    it('in config mode E and Q belong to the canvas, with or without a level to change', () => {
        useAudioStore.setState({ currentMode: 1 });
        render(<NodeCanvas />);
        expect(press('q')).toBe(true);
        expect(press('e')).toBe(true);
        const trackId = addTrackNode();
        act(() => { useGraphStore.getState().selectNodes([trackId]); });

        expect(press('e')).toBe(true);
        expect(useUiViewStore.getState().surface).toBe('arrangement');
    });
});
