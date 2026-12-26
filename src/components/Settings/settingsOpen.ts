/**
 * Whether the settings are open, and which part was asked for. A leaf with no
 * imports but the store, so the top bar and the words of the field can open
 * them before the panel itself is loaded.
 */

import { create } from 'zustand';

export type SettingsPart = 'appearance' | 'assistant' | 'audio' | 'keybindings' | 'updates' | 'about';

interface SettingsPanelState {
    open: boolean;
    /** What was asked for by name, a new object each time: the panel goes there. */
    asked: { part: SettingsPart } | null;
    /** Open at a part, or go there when they are open already. */
    show: (part: SettingsPart) => void;
    toggle: () => void;
    close: () => void;
}

export const useSettingsPanel = create<SettingsPanelState>((set) => ({
    open: false,
    asked: null,
    show: (part) => set({ open: true, asked: { part } }),
    toggle: () => set((state) => ({ open: !state.open, asked: null })),
    close: () => set({ open: false, asked: null }),
}));
