import { create } from 'zustand';

/** The places that edit with a selection and a viewport of their own. */
export type EditingSurfaceId = 'canvas' | 'arrangement';
/** Every place a hand can be: the editing ones, and those that take their place: Studio, ComfyUI's own page, the words of the song, and all the songs, where this one is a sheet among the others. */
export type SurfaceId = EditingSurfaceId | 'studio' | 'comfyui' | 'words' | 'songs';

/** Whether a surface takes the place of the canvas and its dock. */
export const coversCanvas = (surface: SurfaceId): boolean => surface !== 'canvas' && surface !== 'arrangement';

/** The dock's height when it opens, and the least one wants inside a clip, as parts of the window. */
export const DOCK_SIZE = 0.38;
export const INSIDE_SIZE = 0.56;
/** Taller than this it hides the canvas. */
const COVERS = 0.68;

interface UiViewState {
    /**
     * Where the hands are, so whose keys answer. The canvas is always there;
     * the timeline is docked below it and never replaces it.
     */
    surface: SurfaceId;
    dockOpen: boolean;
    /** The dock's height as a part of the window, 0 to 1. */
    dockSize: number;
    /** The height the dock goes back to, when something in it asked for more room. */
    sizeBefore: number | null;
    songNodeId: string | null;
    /** The generator Studio shows, when one was chosen (a card's open-in-Studio, a thumbnail); else its first. `''`: a new one, made by its first Make. */
    studioNodeId: string | null;
    /** Counts the times a person chose what Studio shows: each choice is a fresh screen (its field, its row of takes). */
    studioPick: number;
    /** The kind a new generator is made of, when the person chose one on the mark before its first Make. */
    studioKind: string | null;
    /** The node whose workflow ComfyUI's page shows. */
    comfyNodeId: string | null;
    /** The card whose words are open. */
    wordsNodeId: string | null;
    /** Put the hands somewhere. The timeline opens the dock; the canvas is uncovered if the dock hid it. */
    setSurface: (surface: SurfaceId, songNodeId?: string | null) => void;
    /** The hands went there by themselves (a press, focus): nothing opens or closes. */
    handsOn: (surface: EditingSurfaceId) => void;
    /** Open or close the dock (Tab); out of Studio, back to the canvas. */
    toggleDock: () => void;
    setDockOpen: (open: boolean) => void;
    setDockSize: (size: number) => void;
    /** At least this high, until `giveRoomBack`. A height the hand gives it in between stays. */
    askForRoom: (size: number) => void;
    giveRoomBack: () => void;
    /** Studio, showing a generator (`null`: the one it shows already, or its first). */
    openStudio: (nodeId?: string | null) => void;
    /** Into ComfyUI, on the workflow of this node. */
    openComfy: (nodeId: string) => void;
    /** The words of this card as large as the screen. */
    openWords: (nodeId: string) => void;
    /** The person shows another generator in Studio (`''`: a new one), a fresh screen. */
    chooseStudioNode: (nodeId: string | null) => void;
    /** The generator Studio made by a first Make is the one it shows, on the same screen. */
    settleStudioNode: (nodeId: string) => void;
    /** The kind the next generator Studio adds is made of. */
    chooseStudioKind: (kind: string | null) => void;
}

export const useUiViewStore = create<UiViewState>((set) => ({
    surface: 'canvas',
    dockOpen: true,
    dockSize: DOCK_SIZE,
    sizeBefore: null,
    songNodeId: null,
    studioNodeId: null,
    studioPick: 0,
    studioKind: null,
    comfyNodeId: null,
    wordsNodeId: null,
    setSurface: (surface, songNodeId) => set((state) => ({
        surface,
        songNodeId: songNodeId === undefined ? state.songNodeId : songNodeId,
        ...(surface === 'arrangement' ? { dockOpen: true } : {}),
        ...(surface === 'canvas' && state.dockSize > COVERS ? { dockSize: DOCK_SIZE } : {}),
    })),
    handsOn: (surface) => set((state) => (state.surface === surface || coversCanvas(state.surface) ? state : { surface })),
    toggleDock: () => set((state) => {
        if (coversCanvas(state.surface)) return { surface: 'canvas' };
        return state.dockOpen
            ? { dockOpen: false, surface: 'canvas' }
            : { dockOpen: true, surface: 'arrangement' };
    }),
    setDockOpen: (dockOpen) => set((state) => ({
        dockOpen,
        surface: !dockOpen && !coversCanvas(state.surface) ? 'canvas' : state.surface,
    })),
    setDockSize: (dockSize) => set({ dockSize: Math.max(0, Math.min(1, dockSize)), sizeBefore: null }),
    askForRoom: (size) => set((state) => (state.dockSize < size ? { sizeBefore: state.dockSize, dockSize: size } : state)),
    giveRoomBack: () => set((state) => (state.sizeBefore === null ? state : { dockSize: state.sizeBefore, sizeBefore: null })),
    openStudio: (nodeId) => set((state) => (nodeId === undefined || nodeId === null
        ? { surface: 'studio' }
        : { surface: 'studio', studioNodeId: nodeId, studioPick: state.studioPick + 1, studioKind: null })),
    openComfy: (comfyNodeId) => set({ surface: 'comfyui', comfyNodeId }),
    openWords: (wordsNodeId) => set({ surface: 'words', wordsNodeId }),
    chooseStudioNode: (studioNodeId) => set((state) => ({ studioNodeId, studioPick: state.studioPick + 1, studioKind: null })),
    settleStudioNode: (studioNodeId) => set({ studioNodeId }),
    chooseStudioKind: (studioKind) => set({ studioKind }),
}));
