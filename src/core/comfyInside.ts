/**
 * Going inside a workflow of the person's ComfyUI: into ComfyUI itself
 * (`components/ComfyInside`). What the rest of the app knows of that page:
 * whether the workflow it shows has changes that are not saved there, and
 * how to save them.
 */

import { create } from 'zustand';

interface ComfyInsideState {
    changed: boolean;
    /** Save as ComfyUI saves; null while its page was never opened. */
    save: (() => void) | null;
}

export const useComfyInside = create<ComfyInsideState>(() => ({ changed: false, save: null }));
