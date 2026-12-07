/**
 * Whether the core's library panel is open: a store slice, so the View menu,
 * the node menu's Library and the relink sheet reach the one renderer,
 * `CoreLibraryPanel`. A leaf with no imports but the store, so the
 * always-loaded menu bar can open it.
 */

import { create } from 'zustand';

interface CoreLibraryPanelState {
    open: boolean;
    show: () => void;
    close: () => void;
    toggle: () => void;
}

/** The core library panel's open state. */
export const useCoreLibraryPanel = create<CoreLibraryPanelState>((set) => ({
    open: false,
    show: () => set({ open: true }),
    close: () => set({ open: false }),
    toggle: () => set((state) => ({ open: !state.open })),
}));
