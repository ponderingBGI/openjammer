/**
 * Whether the old desktop app's song waits to be brought onto the core
 * (`desktopOldSong.ts`): File ▸ Import Old Song shows while it does. A leaf,
 * so the always-loaded menu does not pull the importer.
 */

import { create } from 'zustand';

export const useDesktopOldSong = create<{ waiting: boolean }>(() => ({ waiting: false }));
