/** How a patch opens: the address (`?view=`, `?chrome=0`), else as it was left. */

import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useCoreRuntime } from '../../../core/coreRuntime';
import { useUiViewStore } from '../../../store/uiViewStore';
import { applyChrome, chromeHidden, openAsLeft, showsTransport, recallSurface, rememberSurface, useSurfaceMemory, viewFromAddress } from '../surfaceMemory';
import { patchKey } from '../../../core/patchKey';

// The view is fitted once the patch is read; no engine reads one here.
vi.mock('../../../core/liveBinding', () => ({ liveBinding: () => new Promise(() => undefined) }));

const reset = () => useUiViewStore.setState({ surface: 'canvas', dockOpen: true, songNodeId: null, studioNodeId: null, studioPick: 0, studioKind: null });

beforeEach(() => {
    localStorage.clear();
    reset();
});

afterEach(() => {
    cleanup();
    useCoreRuntime.setState({ binding: null, hub: null, status: 'idle', engine: undefined });
    window.history.replaceState(null, '', '/');
    document.documentElement.classList.remove('oj-chromeless');
});

describe('the address', () => {
    it('?view= names a surface; anything else is nothing', () => {
        expect(viewFromAddress('?core=1&view=studio')).toBe('studio');
        expect(viewFromAddress('?view=arrangement')).toBe('arrangement');
        expect(viewFromAddress('?view=pianoroll')).toBeNull();
        expect(viewFromAddress('?view=')).toBeNull();
        expect(viewFromAddress('')).toBeNull();
    });

    it('the transport pill shows on the music surfaces only, and never with ?chrome=0', () => {
        expect(showsTransport('canvas', false)).toBe(true);
        expect(showsTransport('arrangement', false)).toBe(true);
        expect(showsTransport('studio', false)).toBe(false);
        expect(showsTransport('canvas', true)).toBe(false);
    });

    it('?chrome=0 hides the chrome, and the surfaces start at the top', () => {
        expect(chromeHidden('?view=studio&chrome=0')).toBe(true);
        expect(chromeHidden('?view=studio&chrome=1')).toBe(false);
        expect(chromeHidden('')).toBe(false);
        const root = document.createElement('div');
        expect(applyChrome('?chrome=0', root)).toBe(true);
        expect(root.classList.contains('oj-chromeless')).toBe(true);
        expect(applyChrome('', root)).toBe(false);
        expect(root.classList.contains('oj-chromeless')).toBe(false);
    });
});

describe('the surface kept per patch', () => {
    it('is kept under the patch: its file, the project in a page, or one for a door', () => {
        expect(patchKey('/songs/set.oj', false, null)).toBe('file:/songs/set.oj');
        expect(patchKey(undefined, true, 'p1')).toBe('page:p1');
        expect(patchKey(undefined, false, null)).toBe('door');
        rememberSurface('file:/a.oj', 'studio');
        rememberSurface('file:/b.oj', 'arrangement');
        expect(recallSurface('file:/a.oj')).toBe('studio');
        expect(recallSurface('file:/b.oj')).toBe('arrangement');
        expect(recallSurface('file:/c.oj')).toBeNull();
        localStorage.setItem('openjammer:surface:file:/d.oj', 'nonsense');
        expect(recallSurface('file:/d.oj')).toBeNull();
    });

    it('opens the kept surface once the patch is known, and keeps each later choice', () => {
        rememberSurface('file:/a.oj', 'studio');
        useCoreRuntime.setState({ binding: {} as never, engine: { patch: '/a.oj' } as never });
        renderHook(() => useSurfaceMemory());
        expect(useUiViewStore.getState().surface).toBe('studio');
        act(() => useUiViewStore.getState().setSurface('arrangement'));
        expect(recallSurface('file:/a.oj')).toBe('arrangement');
        // Another patch: its own choice, none yet, so the timeline stays as it is.
        act(() => useCoreRuntime.setState({ engine: { patch: '/b.oj' } as never }));
        expect(useUiViewStore.getState().dockOpen).toBe(true);
        act(() => useUiViewStore.getState().toggleDock());
        expect(recallSurface('file:/b.oj')).toBe('canvas');
        expect(recallSurface('file:/a.oj')).toBe('arrangement');
    });

    it('the address wins over what was kept, for the first patch', () => {
        rememberSurface('file:/a.oj', 'arrangement');
        window.history.replaceState(null, '', '/?core=1&view=studio');
        useCoreRuntime.setState({ binding: {} as never, engine: { patch: '/a.oj' } as never });
        renderHook(() => useSurfaceMemory());
        expect(useUiViewStore.getState().surface).toBe('studio');
    });

    it('is as the page was left before the engine says which patch it is', () => {
        openAsLeft('');
        expect(useUiViewStore.getState().dockOpen).toBe(true);
        rememberSurface('door', 'canvas');
        openAsLeft('?view=arrangement');
        expect(useUiViewStore.getState().dockOpen).toBe(true);
        openAsLeft('');
        expect(useUiViewStore.getState().dockOpen).toBe(false);
        // This patch was left with the timeline up.
        localStorage.setItem('openjammer:surface:file:/a.oj', 'arrangement');
        renderHook(() => useSurfaceMemory());
        act(() => useCoreRuntime.setState({ binding: {} as never, engine: { patch: '/a.oj' } as never }));
        expect(useUiViewStore.getState().dockOpen).toBe(true);
    });

    it('what is chosen before the engine is there stays, and is kept', () => {
        rememberSurface('door', 'arrangement');
        openAsLeft('');
        renderHook(() => useSurfaceMemory());
        act(() => useUiViewStore.getState().toggleDock());
        act(() => useCoreRuntime.setState({ binding: {} as never }));
        expect(useUiViewStore.getState().dockOpen).toBe(false);
        expect(recallSurface('door')).toBe('canvas');
    });

    it('does nothing before the engine is there', () => {
        rememberSurface('door', 'studio');
        useCoreRuntime.setState({ binding: null });
        renderHook(() => useSurfaceMemory());
        expect(useUiViewStore.getState().surface).toBe('canvas');
    });
});
