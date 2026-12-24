/**
 * The steps as the page shows them: whose they are, whether their line is
 * out, and which one is looked at. A leaf with no imports but the stores, so
 * the top bar has it before the engine's side is loaded.
 */

import { create } from 'zustand';
import { coversCanvas, useUiViewStore } from '../store/uiViewStore';
import type { StepKeeper } from './keeper';

interface StepsView {
    /** Null while no project's steps are there to show. */
    keeper: StepKeeper | null;
    /** Grows with every change, so that who shows the steps shows them again. */
    turn: number;
    /** Whether the line of steps is out. */
    open: boolean;
    /** The step whose moment is looked at (0: how the project began). */
    chosen: number | null;
    toggle: () => void;
    show: () => void;
    close: () => void;
    /** Escape: lets go of the moment, then of the line. False when there is neither. */
    stepOut: () => boolean;
    choose: (id: number | null) => void;
}

/** The line lies over the canvas: whoever asks for it from Studio or another page over it goes back there. False when they were there. */
function uncover(): boolean {
    const { surface, setSurface } = useUiViewStore.getState();
    if (!coversCanvas(surface)) return false;
    setSurface('canvas');
    return true;
}

export const useSteps = create<StepsView>((set, get) => ({
    keeper: null,
    turn: 0,
    open: false,
    chosen: null,
    toggle: () => {
        const uncovered = uncover();
        set(({ open }) => ({ open: uncovered || !open, chosen: null }));
    },
    show: () => {
        uncover();
        set({ open: true });
    },
    close: () => set({ open: false, chosen: null }),
    stepOut: () => {
        const { open, chosen } = get();
        if (open) set(chosen !== null ? { chosen: null } : { open: false });
        return open;
    },
    choose: (chosen) => set({ chosen }),
}));
