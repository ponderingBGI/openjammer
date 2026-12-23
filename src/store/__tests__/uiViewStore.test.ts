import { beforeEach, describe, expect, it } from 'vitest';
import { DOCK_SIZE, INSIDE_SIZE, useUiViewStore } from '../uiViewStore';

const view = () => useUiViewStore.getState();

describe('uiViewStore', () => {
    beforeEach(() => {
        useUiViewStore.setState({ surface: 'canvas', dockOpen: true, dockSize: DOCK_SIZE, sizeBefore: null, songNodeId: null, studioNodeId: null, studioPick: 0, studioKind: null });
    });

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

    it('makes the dock taller for the inside of a clip, and gives the height back after', () => {
        view().askForRoom(INSIDE_SIZE);
        expect(view().dockSize).toBe(INSIDE_SIZE);
        // From one clip into another: what it goes back to is still the first height.
        view().askForRoom(INSIDE_SIZE);
        view().giveRoomBack();
        expect(view()).toMatchObject({ dockSize: DOCK_SIZE, sizeBefore: null });
        // Pulled to another height meanwhile, it keeps that one.
        view().askForRoom(INSIDE_SIZE);
        view().setDockSize(0.6);
        view().giveRoomBack();
        expect(view().dockSize).toBe(0.6);
        // Higher already, there is nothing to ask for.
        view().askForRoom(INSIDE_SIZE);
        expect(view().dockSize).toBe(0.6);
    });

    it('Tab leaves Studio for the canvas', () => {
        view().openStudio('gen');
        view().toggleDock();
        expect(view()).toMatchObject({ surface: 'canvas', dockOpen: true });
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
