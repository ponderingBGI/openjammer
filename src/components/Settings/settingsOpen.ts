/**
 * Whether the settings are open, and where: at their first page, or at a
 * category that was asked for. A leaf with no imports but the store, so the top
 * bar and the words of the field can open them before the panel is loaded.
 */

import { create } from 'zustand';
import type { Category } from '../../store/setting';

interface SettingsPanelState {
    open: boolean;
    /** What was asked for by name, a new object each time: the panel goes there. */
    asked: { category: Category; /** The one row of it that is meant. */ setting?: string } | null;
    /** Open at a category, or go there when they are open already. */
    show: (category: Category, setting?: string) => void;
    toggle: () => void;
    close: () => void;
}

export const useSettingsPanel = create<SettingsPanelState>((set) => ({
    open: false,
    asked: null,
    show: (category, setting) => set({ open: true, asked: { category, setting } }),
    toggle: () => set((state) => ({ open: !state.open, asked: null })),
    close: () => set({ open: false, asked: null }),
}));
