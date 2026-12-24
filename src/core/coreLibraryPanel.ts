/**
 * Whether the core's library panel is open: a store slice, so the top bar,
 * the field and the relink sheet reach the one renderer, `CoreLibraryPanel`.
 * A leaf with no imports but the store, so the always-loaded bar can open it.
 */

import { create } from 'zustand';
import type { SoundLetGo } from './coreSamples';

/** What waits for a sound: the card, what it is called, and how it takes one. */
export interface Waiting {
    node: string;
    name: string;
    take: (sound: SoundLetGo) => void;
}

interface CoreLibraryPanelState {
    open: boolean;
    /** The list of songs it shows (`listStore`), or null for everything. */
    list: string | null;
    /** The artists that are played most stand in its place (`components/Artists`). */
    artists: boolean;
    showArtists: (on: boolean) => void;
    /** What the next sound goes to instead of the canvas, while the library is open. */
    waits: Waiting | null;
    show: () => void;
    close: () => void;
    toggle: () => void;
    /** Show a list, or everything, and open the library for it. */
    showList: (id: string | null) => void;
    /** Open the library for a card that takes a sound. */
    waitFor: (waits: Waiting) => void;
    /** Nothing waits any more, or not this card. A library that was opened for it closes. */
    waitedFor: (node: string) => void;
}

/** Whether the library was open before a card asked for it. */
let before = false;

/** The core library panel's open state. */
export const useCoreLibraryPanel = create<CoreLibraryPanelState>((set) => ({
    open: false,
    list: null,
    artists: false,
    waits: null,
    // Nothing is chosen for a card among the artists.
    showArtists: (artists) => set({ open: true, artists, waits: null }),
    show: () => set({ open: true, artists: false }),
    close: () => set({ open: false, waits: null }),
    toggle: () => set((state) => ({ open: !state.open, artists: false, waits: null })),
    showList: (list) => set({ open: true, list, artists: false }),
    waitFor: (waits) => set((state) => {
        if (!state.waits) before = state.open;
        return { open: true, artists: false, waits };
    }),
    waitedFor: (node) => set((state) => (state.waits?.node === node ? { open: before, waits: null } : state)),
}));
