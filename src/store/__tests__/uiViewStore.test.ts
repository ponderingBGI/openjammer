import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { createElement } from 'react';
import { _resetCoreModeForTests } from '../../core/coreSwitch';
import { SurfaceSwitcher } from '../../components/Shell/SurfaceSwitcher';
import { useUiViewStore } from '../uiViewStore';

describe('uiViewStore', () => {
    beforeEach(() => useUiViewStore.setState({ surface: 'canvas', songNodeId: null }));
    afterEach(() => {
        cleanup();
        _resetCoreModeForTests();
    });

    it('toggles between canvas and arrangement without losing the Song binding', () => {
        useUiViewStore.getState().setSurface('arrangement', 'song-1');
        expect(useUiViewStore.getState()).toMatchObject({ surface: 'arrangement', songNodeId: 'song-1' });
        useUiViewStore.getState().toggle();
        expect(useUiViewStore.getState()).toMatchObject({ surface: 'canvas', songNodeId: 'song-1' });
        useUiViewStore.getState().toggle();
        expect(useUiViewStore.getState().surface).toBe('arrangement');
    });

    /*
     * On the core the arrangement editor would edit the local arrangement
     * store, which the engine never sees and nothing saves: it stays shut.
     */
    it('keeps the canvas on the core, whichever way the arrangement is asked for', () => {
        _resetCoreModeForTests(true);
        const view = useUiViewStore.getState();
        const ways = [
            () => view.toggle(),
            () => view.setSurface('arrangement', 'song-1'),
            () => view.openPianoRoll('clip-1'),
            () => view.closePianoRoll(),
        ];
        for (const way of ways) {
            way();
            expect(useUiViewStore.getState().surface).toBe('canvas');
        }

        render(createElement(SurfaceSwitcher));
        for (const tab of screen.getAllByRole('tab')) expect((tab as HTMLButtonElement).disabled).toBe(true);
        expect(screen.getByText(/arrangement is not on the core yet/i)).toBeTruthy();
    });
});
