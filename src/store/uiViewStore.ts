import { create } from 'zustand';
import { isCoreMode } from '../core/coreSwitch';

/** The surfaces that edit with a selection and a viewport of their own. */
export type EditingSurfaceId = 'canvas' | 'arrangement' | 'pianoroll';
/** Every surface the app shows: the editing ones, and Studio. */
export type SurfaceId = EditingSurfaceId | 'studio';

interface UiViewState {
    surface: SurfaceId;
    songNodeId: string | null;
    pianoRollClipId: string | null;
    /** The generator Studio shows, when one was chosen (a card's open-in-Studio, a thumbnail); else its first. `''`: a new one, made by its first Make. */
    studioNodeId: string | null;
    /** Counts the times a person chose what Studio shows: each choice is a fresh screen (its field, its row of takes). */
    studioPick: number;
    /** The kind a new generator is made of, when the person chose one on the mark before its first Make. */
    studioKind: string | null;
    setSurface: (surface: SurfaceId, songNodeId?: string | null) => void;
    /** The next surface in the switch's order (Tab on the stage floor). */
    toggle: () => void;
    openPianoRoll: (clipId: string) => void;
    closePianoRoll: () => void;
    /** Studio, showing a generator (`null`: the one it shows already, or its first). */
    openStudio: (nodeId?: string | null) => void;
    /** The person shows another generator in Studio (`''`: a new one), a fresh screen. */
    chooseStudioNode: (nodeId: string | null) => void;
    /** The generator Studio made by a first Make is the one it shows, on the same screen. */
    settleStudioNode: (nodeId: string) => void;
    /** The kind the next generator Studio adds is made of. */
    chooseStudioKind: (kind: string | null) => void;
}

/**
 * Whether Studio is there: it is a view of a patch the core serves (on the
 * desktop app's engine, one behind a door, or the engine in a page, where it
 * says that pictures need the desktop app). The old engine has no generators.
 */
export function studioAvailable(): boolean {
    return isCoreMode();
}

/** The surfaces the switch shows and Tab walks, in order. */
export function switchSurfaces(): SurfaceId[] {
    return studioAvailable() ? ['canvas', 'arrangement', 'studio'] : ['canvas', 'arrangement'];
}

/** The surface after `surface` in the switch's order: the piano roll is a room of the arrangement. */
export function nextSurface(surface: SurfaceId, order: readonly SurfaceId[] = switchSurfaces()): SurfaceId {
    const at = order.indexOf(surface === 'pianoroll' ? 'arrangement' : surface);
    return order[(at + 1) % order.length] ?? 'canvas';
}

/**
 * Every way onto a surface goes through here. On the core (`?core=1`) the
 * arrangement and the piano roll edit the song beside the served patch
 * (`src/core/coreSong.ts`), so every surface is open there too. Studio is
 * there only on the core.
 */
const onSurface = (surface: SurfaceId): SurfaceId => (surface === 'studio' && !studioAvailable() ? 'canvas' : surface);

export const useUiViewStore = create<UiViewState>((set) => ({
    surface: 'canvas',
    songNodeId: null,
    pianoRollClipId: null,
    studioNodeId: null,
    studioPick: 0,
    studioKind: null,
    setSurface: (surface, songNodeId) => set((state) => ({
        surface: onSurface(surface),
        songNodeId: songNodeId === undefined ? state.songNodeId : songNodeId,
    })),
    toggle: () => set((state) => ({
        surface: onSurface(nextSurface(state.surface)),
    })),
    openPianoRoll: (pianoRollClipId) => set({ surface: onSurface('pianoroll'), pianoRollClipId }),
    closePianoRoll: () => set({ surface: onSurface('arrangement') }),
    openStudio: (nodeId) => set((state) => (nodeId === undefined || nodeId === null
        ? { surface: onSurface('studio') }
        : { surface: onSurface('studio'), studioNodeId: nodeId, studioPick: state.studioPick + 1, studioKind: null })),
    chooseStudioNode: (studioNodeId) => set((state) => ({ studioNodeId, studioPick: state.studioPick + 1, studioKind: null })),
    settleStudioNode: (studioNodeId) => set({ studioNodeId }),
    chooseStudioKind: (studioKind) => set({ studioKind }),
}));
