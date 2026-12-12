/**
 * Getting into Studio and out: the switch's order and the Tab cycle (Studio
 * only on the core), the address (`?view=studio`, `?chrome=0`), and the
 * surface kept per patch.
 */

import { act, cleanup, fireEvent, render, renderHook, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { _resetCoreModeForTests } from '../../../core/coreSwitch';
import { useCoreRuntime } from '../../../core/coreRuntime';
import { nextSurface, studioAvailable, switchSurfaces, useUiViewStore } from '../../../store/uiViewStore';
import { applyChrome, chromeHidden, patchKey, showsTransport, recallSurface, rememberSurface, useSurfaceMemory, viewFromAddress } from '../surfaceMemory';
import { SurfaceSwitcher } from '../SurfaceSwitcher';

const reset = () => useUiViewStore.setState({ surface: 'canvas', songNodeId: null, pianoRollClipId: null, studioNodeId: null, studioPick: 0, studioKind: null });

beforeEach(() => {
    localStorage.clear();
    reset();
});

afterEach(() => {
    cleanup();
    _resetCoreModeForTests(undefined);
    useCoreRuntime.setState({ binding: null, hub: null, status: 'idle', engine: undefined });
    window.history.replaceState(null, '', '/');
    document.documentElement.classList.remove('oj-chromeless');
});

describe('the switch and Tab', () => {
    it('on the core: Canvas, Arrangement, Studio, and round again; the piano roll counts as the arrangement', () => {
        _resetCoreModeForTests(true);
        expect(studioAvailable()).toBe(true);
        expect(switchSurfaces()).toEqual(['canvas', 'arrangement', 'studio']);
        expect(nextSurface('canvas')).toBe('arrangement');
        expect(nextSurface('arrangement')).toBe('studio');
        expect(nextSurface('studio')).toBe('canvas');
        expect(nextSurface('pianoroll')).toBe('studio');
        const view = useUiViewStore.getState();
        view.toggle();
        view.toggle();
        expect(useUiViewStore.getState().surface).toBe('studio');
        useUiViewStore.getState().toggle();
        expect(useUiViewStore.getState().surface).toBe('canvas');
    });

    it('off the core there is no Studio: Tab goes between the two, and asking for Studio opens the canvas', () => {
        _resetCoreModeForTests(false);
        expect(switchSurfaces()).toEqual(['canvas', 'arrangement']);
        useUiViewStore.getState().toggle();
        expect(useUiViewStore.getState().surface).toBe('arrangement');
        useUiViewStore.getState().toggle();
        expect(useUiViewStore.getState().surface).toBe('canvas');
        useUiViewStore.getState().openStudio('gen');
        expect(useUiViewStore.getState().surface).toBe('canvas');
    });

    it('the switch shows Studio on the core only, and choosing it opens it', () => {
        _resetCoreModeForTests(false);
        const { unmount } = render(<SurfaceSwitcher />);
        expect(screen.queryByRole('radio', { name: 'Studio' }) ?? screen.queryByText('Studio')).toBeNull();
        unmount();
        _resetCoreModeForTests(true);
        render(<SurfaceSwitcher />);
        const studio = screen.getByText('Studio');
        fireEvent.click(studio);
        expect(useUiViewStore.getState().surface).toBe('studio');
    });

    it("a card's open-in-Studio shows that generator, as a fresh screen; a thumbnail's choice too", () => {
        _resetCoreModeForTests(true);
        useUiViewStore.getState().openStudio('gen2');
        expect(useUiViewStore.getState()).toMatchObject({ surface: 'studio', studioNodeId: 'gen2', studioPick: 1 });
        // Opened again with no node: the one shown stays, on the same screen.
        useUiViewStore.getState().openStudio();
        expect(useUiViewStore.getState()).toMatchObject({ studioNodeId: 'gen2', studioPick: 1 });
        useUiViewStore.getState().chooseStudioNode('');
        expect(useUiViewStore.getState()).toMatchObject({ studioNodeId: '', studioPick: 2 });
        // The node a first Make added is shown on the same screen.
        useUiViewStore.getState().settleStudioNode('codex');
        expect(useUiViewStore.getState()).toMatchObject({ studioNodeId: 'codex', studioPick: 2 });
    });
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
        rememberSurface('file:/b.oj', 'pianoroll');
        expect(recallSurface('file:/a.oj')).toBe('studio');
        expect(recallSurface('file:/b.oj')).toBe('arrangement');
        expect(recallSurface('file:/c.oj')).toBeNull();
        localStorage.setItem('openjammer:surface:file:/d.oj', 'nonsense');
        expect(recallSurface('file:/d.oj')).toBeNull();
    });

    it('opens the kept surface once the patch is known, and keeps each later choice', () => {
        _resetCoreModeForTests(true);
        rememberSurface('file:/a.oj', 'studio');
        useCoreRuntime.setState({ binding: {} as never, engine: { patch: '/a.oj' } as never });
        renderHook(() => useSurfaceMemory());
        expect(useUiViewStore.getState().surface).toBe('studio');
        act(() => useUiViewStore.getState().setSurface('arrangement'));
        expect(recallSurface('file:/a.oj')).toBe('arrangement');
        // Another patch: its own choice, none yet, so where it is stays.
        act(() => useCoreRuntime.setState({ engine: { patch: '/b.oj' } as never }));
        expect(useUiViewStore.getState().surface).toBe('arrangement');
        act(() => useUiViewStore.getState().setSurface('canvas'));
        expect(recallSurface('file:/b.oj')).toBe('canvas');
        expect(recallSurface('file:/a.oj')).toBe('arrangement');
    });

    it('leaves the saved project and its view alone in a disposable picture embed', () => {
        _resetCoreModeForTests(true);
        rememberSurface('door', 'studio');
        window.history.replaceState(null, '', '/?core=web&view=canvas&chrome=0&embed=lycatra');
        useCoreRuntime.setState({ binding: {} as never });
        renderHook(() => useSurfaceMemory());
        expect(useUiViewStore.getState().surface).toBe('canvas');
        act(() => useUiViewStore.getState().setSurface('arrangement'));
        expect(recallSurface('door')).toBe('studio');
    });

    it('the address wins over what was kept, for the first patch', () => {
        _resetCoreModeForTests(true);
        rememberSurface('file:/a.oj', 'arrangement');
        window.history.replaceState(null, '', '/?core=1&view=studio');
        useCoreRuntime.setState({ binding: {} as never, engine: { patch: '/a.oj' } as never });
        renderHook(() => useSurfaceMemory());
        expect(useUiViewStore.getState().surface).toBe('studio');
    });

    it('does nothing off the core, or before the engine is there', () => {
        _resetCoreModeForTests(false);
        rememberSurface('door', 'studio');
        useCoreRuntime.setState({ binding: {} as never });
        renderHook(() => useSurfaceMemory());
        expect(useUiViewStore.getState().surface).toBe('canvas');
        cleanup();
        _resetCoreModeForTests(true);
        useCoreRuntime.setState({ binding: null });
        renderHook(() => useSurfaceMemory());
        expect(useUiViewStore.getState().surface).toBe('canvas');
    });
});
