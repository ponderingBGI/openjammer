/**
 * Whether the core's relink sheet is open: a store slice, so the field, a clip and
 * a sample's own face reach the one renderer, `CoreRelinkDialog`.
 */

import { create } from 'zustand';

interface CoreRelinkState {
    open: boolean;
    show: () => void;
    close: () => void;
}

/** The core relink sheet's open state. */
export const useCoreRelink = create<CoreRelinkState>((set) => ({
    open: false,
    show: () => set({ open: true }),
    close: () => set({ open: false }),
}));
