import { create } from 'zustand';

/** The places that edit with a selection and a viewport of their own. */
export type EditingSurfaceId = 'canvas' | 'arrangement' | 'pianoroll';
/** The rooms of the dock below the canvas. */
export type DockRoom = Exclude<EditingSurfaceId, 'canvas'>;
/** Every place a hand can be: the editing ones, and the two that cover the canvas: Studio, and ComfyUI's own page. */
export type SurfaceId = EditingSurfaceId | 'studio' | 'comfyui';

/** Whether a surface covers the canvas and its dock whole. */
export const coversCanvas = (surface: SurfaceId): boolean => surface === 'studio' || surface === 'comfyui';

/** The dock's height when it opens, and the least a piano roll wants, as parts of the window. */
export const DOCK_SIZE = 0.38;
export const ROLL_SIZE = 0.68;

interface UiViewState {
    /**
     * Where the hands are, so whose keys answer. The canvas is always there;
     * the timeline is docked below it and never replaces it.
     */
    surface: SurfaceId;
    dockOpen: boolean;
    /** What the dock shows. */
    dockRoom: DockRoom;
    /** The dock's height as a part of the window, 0 to 1. */
    dockSize: number;
    /** The height the dock goes back to when the piano roll closes, when opening it made the dock taller. */
    sizeBeforeRoll: number | null;
    songNodeId: string | null;
    pianoRollClipId: string | null;
    /** The generator Studio shows, when one was chosen (a card's open-in-Studio, a thumbnail); else its first. `''`: a new one, made by its first Make. */
    studioNodeId: string | null;
    /** Counts the times a person chose what Studio shows: each choice is a fresh screen (its field, its row of takes). */
    studioPick: number;
    /** The kind a new generator is made of, when the person chose one on the mark before its first Make. */
    studioKind: string | null;
    /** The node whose workflow ComfyUI's page shows. */
    comfyNodeId: string | null;
    /** Put the hands somewhere. A room of the dock opens it; the canvas is uncovered if the dock hid it. */
    setSurface: (surface: SurfaceId, songNodeId?: string | null) => void;
    /** The hands went there by themselves (a press, focus): nothing opens or closes. */
    handsOn: (surface: EditingSurfaceId) => void;
    /** Open or close the dock (Tab); out of Studio, back to the canvas. */
    toggleDock: () => void;
    setDockOpen: (open: boolean) => void;
    setDockSize: (size: number) => void;
    openPianoRoll: (clipId: string) => void;
    closePianoRoll: () => void;
    /** Studio, showing a generator (`null`: the one it shows already, or its first). */
    openStudio: (nodeId?: string | null) => void;
    /** Into ComfyUI, on the workflow of this node. */
    openComfy: (nodeId: string) => void;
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
    dockRoom: 'arrangement',
    dockSize: DOCK_SIZE,
    sizeBeforeRoll: null,
    songNodeId: null,
    pianoRollClipId: null,
    studioNodeId: null,
    studioPick: 0,
    studioKind: null,
    comfyNodeId: null,
    setSurface: (surface, songNodeId) => set((state) => ({
        surface,
        songNodeId: songNodeId === undefined ? state.songNodeId : songNodeId,
        ...(surface === 'arrangement' || surface === 'pianoroll' ? { dockOpen: true, dockRoom: surface } : {}),
        ...(surface === 'canvas' && state.dockSize > ROLL_SIZE ? { dockSize: DOCK_SIZE } : {}),
    })),
    handsOn: (surface) => set((state) => (state.surface === surface || coversCanvas(state.surface) ? state : { surface })),
    toggleDock: () => set((state) => {
        if (coversCanvas(state.surface)) return { surface: 'canvas' };
        return state.dockOpen
            ? { dockOpen: false, surface: 'canvas' }
            : { dockOpen: true, surface: state.dockRoom };
    }),
    setDockOpen: (dockOpen) => set((state) => ({
        dockOpen,
        surface: !dockOpen && !coversCanvas(state.surface) ? 'canvas' : state.surface,
    })),
    setDockSize: (dockSize) => set({ dockSize: Math.max(0, Math.min(1, dockSize)), sizeBeforeRoll: null }),
    openPianoRoll: (pianoRollClipId) => set((state) => ({
        surface: 'pianoroll',
        dockRoom: 'pianoroll',
        dockOpen: true,
        pianoRollClipId,
        ...(state.dockSize < ROLL_SIZE ? { sizeBeforeRoll: state.dockSize, dockSize: ROLL_SIZE } : {}),
    })),
    closePianoRoll: () => set((state) => ({
        surface: 'arrangement',
        dockRoom: 'arrangement',
        dockOpen: true,
        dockSize: state.sizeBeforeRoll ?? state.dockSize,
        sizeBeforeRoll: null,
    })),
    openStudio: (nodeId) => set((state) => (nodeId === undefined || nodeId === null
        ? { surface: 'studio' }
        : { surface: 'studio', studioNodeId: nodeId, studioPick: state.studioPick + 1, studioKind: null })),
    openComfy: (comfyNodeId) => set({ surface: 'comfyui', comfyNodeId }),
    chooseStudioNode: (studioNodeId) => set((state) => ({ studioNodeId, studioPick: state.studioPick + 1, studioKind: null })),
    settleStudioNode: (studioNodeId) => set({ studioNodeId }),
    chooseStudioKind: (studioKind) => set({ studioKind }),
}));
