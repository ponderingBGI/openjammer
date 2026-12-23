import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { _resetCoreModeForTests } from '../../core/coreSwitch';
import { DOCK_SIZE, ROLL_SIZE, useUiViewStore } from '../uiViewStore';

const view = () => useUiViewStore.getState();

describe('uiViewStore', () => {
    beforeEach(() => {
        _resetCoreModeForTests(true);
        useUiViewStore.setState({ surface: 'canvas', dockOpen: true, dockRoom: 'arrangement', dockSize: DOCK_SIZE, sizeBeforeRoll: null, songNodeId: null, pianoRollClipId: null, studioNodeId: null, studioPick: 0, studioKind: null });
    });
    afterEach(() => _resetCoreModeForTests(undefined));

    it('the timeline opens and closes under the canvas; the hands follow, and the song stays bound', () => {
        view().setSurface('arrangement', 'song-1');
        view().toggleDock();
        expect(view()).toMatchObject({ dockOpen: false, surface: 'canvas', songNodeId: 'song-1' });
        view().toggleDock();
        expect(view()).toMatchObject({ dockOpen: true, surface: 'arrangement', songNodeId: 'song-1' });
    });

    it('a press on the canvas moves the hands there and leaves the timeline open', () => {
        view().setSurface('arrangement');
        view().handsOn('canvas');
        expect(view()).toMatchObject({ surface: 'canvas', dockOpen: true });
    });

    it('a piano roll makes the dock taller, and gives the height back when it closes', () => {
        view().openPianoRoll('clip-1');
        expect(view()).toMatchObject({ surface: 'pianoroll', dockRoom: 'pianoroll', dockSize: ROLL_SIZE, pianoRollClipId: 'clip-1' });
        view().closePianoRoll();
        expect(view()).toMatchObject({ surface: 'arrangement', dockRoom: 'arrangement', dockSize: DOCK_SIZE });
        // Pulled to another height meanwhile, it keeps that one.
        view().openPianoRoll('clip-1');
        view().setDockSize(0.8);
        view().closePianoRoll();
        expect(view().dockSize).toBe(0.8);
    });

    it('Tab leaves Studio for the canvas, and off the core there is no Studio', () => {
        view().openStudio('gen');
        view().toggleDock();
        expect(view()).toMatchObject({ surface: 'canvas', dockOpen: true });
        _resetCoreModeForTests(false);
        view().openStudio('gen');
        expect(view().surface).toBe('canvas');
    });

    it("a card's open-in-Studio shows that generator, as a fresh screen; a thumbnail's choice too", () => {
        view().openStudio('gen2');
        expect(view()).toMatchObject({ surface: 'studio', studioNodeId: 'gen2', studioPick: 1 });
        // Opened again with no node: the one shown stays, on the same screen.
        view().openStudio();
        expect(view()).toMatchObject({ studioNodeId: 'gen2', studioPick: 1 });
        view().chooseStudioNode('');
        expect(view()).toMatchObject({ studioNodeId: '', studioPick: 2 });
        // The node a first Make added is shown on the same screen.
        view().settleStudioNode('codex');
        expect(view()).toMatchObject({ studioNodeId: 'codex', studioPick: 2 });
    });
});
