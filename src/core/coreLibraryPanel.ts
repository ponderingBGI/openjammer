/**
 * Whether the core's library panel is open: a store slice, so the View menu,
 * the node menu's Library and the relink sheet reach the one renderer,
 * `CoreLibraryPanel`. A leaf with no imports but the store, so the
 * always-loaded menu bar can open it.
 */

import { create } from 'zustand';

interface CoreLibraryPanelState {
    open: boolean;
    /** The list of songs it shows (`listStore`), or null for everything. */
    list: string | null;
    /** The artists that are played most stand in its place (`components/Artists`). */
    artists: boolean;
    showArtists: (on: boolean) => void;
    show: () => void;
    close: () => void;
    toggle: () => void;
    /** Show a list, or everything, and open the library for it. */
    showList: (id: string | null) => void;
}

/** The core library panel's open state. */
export const useCoreLibraryPanel = create<CoreLibraryPanelState>((set) => ({
    open: false,
    list: null,
    artists: false,
    showArtists: (artists) => set({ open: true, artists }),
    show: () => set({ open: true, artists: false }),
    close: () => set({ open: false }),
    toggle: () => set((state) => ({ open: !state.open, artists: false })),
    showList: (list) => set({ open: true, list, artists: false }),
}));
