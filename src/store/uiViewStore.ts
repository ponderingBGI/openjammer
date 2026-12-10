import { create } from 'zustand';
import { inWebCore } from '../core/coreSwitch';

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
 * Every way onto a surface goes through here. On the core (`?core=1`) the
 * arrangement and the piano roll edit the song beside the served patch
 * (`src/core/coreSong.ts`), so every surface is open there too. The engine
 * in a page (`?core=web`) holds no song yet: there only the canvas is open.
 */
const onSurface = (surface: SurfaceId): SurfaceId => (inWebCore() ? 'canvas' : surface);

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
