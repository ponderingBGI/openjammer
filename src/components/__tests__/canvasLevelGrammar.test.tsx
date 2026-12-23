/**
 * The level grammar on the canvas: `E` goes in, `Q` comes out. The letters are
 * the canvas's whenever it hears them: a keyboard that is on takes its notes
 * before (`core/coreKeys.ts`).
 */

import { act, cleanup, render } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { NodeCanvas } from '../Canvas/NodeCanvas';
import { useCanvasNavigationStore } from '../../store/canvasNavigationStore';
import { useGraphStore } from '../../store/graphStore';
import { useUiViewStore } from '../../store/uiViewStore';
import { resolveKeydown } from '../../keymap/arbiter';
import { closePatch, GROUP, showPatch } from '../../core/__tests__/corePatch';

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
    act(() => showPatch(['node drums timeline.track']));
    return 'drums';
}

describe('the level grammar on the canvas', () => {
    beforeEach(() => {
        localStorage.clear();
        closePatch();
        useCanvasNavigationStore.setState({ currentViewNodeId: null, views: new Map() });
        useUiViewStore.getState().setSurface('canvas');
    });

    it('E over a track\'s timeline.track node opens the arrangement', () => {
        render(<NodeCanvas />);
        const trackId = addTrackNode();
        act(() => { useGraphStore.getState().selectNodes([trackId]); });

        expect(press('e')).toBe(true);
        expect(useUiViewStore.getState().surface).toBe('arrangement');
    });

    it('E and Q belong to the canvas with nothing to go into and nowhere to go out to', () => {
        render(<NodeCanvas />);
        expect(press('e')).toBe(true);
        expect(press('q')).toBe(true);
        // A speaker has no inner canvas.
        act(() => showPatch(['node out audio.out']));
        act(() => { useGraphStore.getState().selectNodes(['out']); });
        expect(press('e')).toBe(true);
        expect(useUiViewStore.getState().surface).toBe('canvas');
    });

    it('Q inside a node exits the level', () => {
        render(<NodeCanvas />);
        act(() => showPatch(['node group group.1'], [GROUP]));
        act(() => { useCanvasNavigationStore.setState({ currentViewNodeId: 'group' }); });
        expect(press('q')).toBe(true);
        expect(useCanvasNavigationStore.getState().currentViewNodeId, 'inside a node Q comes back out').toBeNull();
    });
});
