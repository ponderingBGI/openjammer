/**
 * While the assistant's `write_node` waits for the app's Rust install: how
 * far it is, for the one pill on the assistant's message (`ChatMessage`). A
 * leaf with no imports of the core, so the always-loaded chat does not pull
 * in the core's chunk. `coreRust.ts` sets it.
 */

import { create } from 'zustand';

/** How far the install is (0 to 1), while the assistant waits for it. Null when it does not wait. */
export interface RustWait {
    fraction: number | null;
}

export const useRustWait = create<RustWait>(() => ({ fraction: null }));
