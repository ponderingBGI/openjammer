import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { createElement } from 'react';
import { SurfaceSwitcher } from '../../components/Shell/SurfaceSwitcher';
import { useUiViewStore } from '../uiViewStore';

describe('uiViewStore', () => {
    beforeEach(() => useUiViewStore.setState({ surface: 'canvas', songNodeId: null }));
    afterEach(() => {
        cleanup();
    });

    it('toggles through arrangement, Studio and canvas without losing the Song binding', () => {
        useUiViewStore.getState().setSurface('arrangement', 'song-1');
        expect(useUiViewStore.getState()).toMatchObject({ surface: 'arrangement', songNodeId: 'song-1' });
        useUiViewStore.getState().toggle();
        expect(useUiViewStore.getState()).toMatchObject({ surface: 'studio', songNodeId: 'song-1' });
        useUiViewStore.getState().toggle();
        expect(useUiViewStore.getState()).toMatchObject({ surface: 'canvas', songNodeId: 'song-1' });
        useUiViewStore.getState().toggle();
        expect(useUiViewStore.getState().surface).toBe('arrangement');
    });

    /*
     * On the core the arrangement and the piano roll edit the song beside the
     * served patch (`src/core/coreSong.ts`), so they open there as anywhere.
     */
    it('opens the arrangement and the piano roll on the core too', () => {
        const view = useUiViewStore.getState();
        view.toggle();
        expect(useUiViewStore.getState().surface).toBe('arrangement');
        view.openPianoRoll('clip-1');
        expect(useUiViewStore.getState()).toMatchObject({ surface: 'pianoroll', pianoRollClipId: 'clip-1' });
        view.closePianoRoll();
        expect(useUiViewStore.getState().surface).toBe('arrangement');

        render(createElement(SurfaceSwitcher));
        for (const tab of screen.getAllByRole('tab')) expect((tab as HTMLButtonElement).disabled).toBe(false);
        expect(screen.queryByText(/arrangement is not on the core yet/i)).toBeNull();
    });
});
