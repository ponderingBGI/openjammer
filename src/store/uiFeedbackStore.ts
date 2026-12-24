/**
 * UI Feedback Store - Visual feedback for user actions
 */

import { create } from 'zustand';

interface UIFeedbackState {
    /** The cards that refuse something now, and whether it was a cable: that is said where cables are, not on the card. */
    flashingNodes: ReadonlyMap<string, 'cable' | 'other'>;

    flashNode: (nodeId: string, what?: 'cable' | 'other') => void;
}

// Track active timeouts to prevent leaks on rapid re-flashing
const flashTimeouts = new Map<string, ReturnType<typeof setTimeout>>();

export const useUIFeedbackStore = create<UIFeedbackState>((set) => ({
    flashingNodes: new Map(),

    flashNode: (nodeId, what = 'other') => {
        // Cancel any existing timeout for this node
        const existingTimeout = flashTimeouts.get(nodeId);
        if (existingTimeout) {
            clearTimeout(existingTimeout);
        }

        set((state) => {
            return { flashingNodes: new Map(state.flashingNodes).set(nodeId, what) };
        });

        // Auto-clear after animation completes (400ms)
        const timeoutId = setTimeout(() => {
            flashTimeouts.delete(nodeId);
            set((state) => {
                const newFlashing = new Map(state.flashingNodes);
                newFlashing.delete(nodeId);
                return { flashingNodes: newFlashing };
            });
        }, 400);
        flashTimeouts.set(nodeId, timeoutId);
    },
}));
