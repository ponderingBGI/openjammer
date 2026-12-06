import { create } from 'zustand';
import { isCoreMode } from '../core/coreSwitch';

export type SurfaceId = 'canvas' | 'arrangement' | 'pianoroll';

interface UiViewState {
    surface: SurfaceId;
    songNodeId: string | null;
    pianoRollClipId: string | null;
    setSurface: (surface: SurfaceId, songNodeId?: string | null) => void;
    toggle: () => void;
    openPianoRoll: (clipId: string) => void;
    closePianoRoll: () => void;
}

/**
 * On the core (`?core=1`) the canvas is the only surface: the arrangement and
 * piano roll edit the local arrangement store, which the engine never sees and
 * nothing saves (`CORE_ARRANGEMENT_NOTE`). Every way in goes through here.
 */
const onSurface = (surface: SurfaceId): SurfaceId => (isCoreMode() ? 'canvas' : surface);

/** Why the arrangement is shut on the core, for the switch to say. */
export const CORE_ARRANGEMENT_NOTE = 'The arrangement is not on the core yet: its clips would not reach the served patch, so the canvas is the only surface here.';

export const useUiViewStore = create<UiViewState>((set) => ({
    surface: 'canvas',
    songNodeId: null,
    pianoRollClipId: null,
    setSurface: (surface, songNodeId) => set((state) => ({
        surface: onSurface(surface),
        songNodeId: songNodeId === undefined ? state.songNodeId : songNodeId,
    })),
    toggle: () => set((state) => ({
        surface: onSurface(state.surface === 'canvas' ? 'arrangement' : 'canvas'),
    })),
    openPianoRoll: (pianoRollClipId) => set({ surface: onSurface('pianoroll'), pianoRollClipId }),
    closePianoRoll: () => set({ surface: onSurface('arrangement') }),
}));
