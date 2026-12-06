/**
 * Ctrl/Cmd+S and File ▸ Save Project: write this song into its project folder,
 * or ask for a folder when there is none yet.
 *
 * On the core (`?core=1`) the engine writes the patch as each edit lands, and
 * what the graph store holds is only its projection: written through the
 * project store it would land in an old project's folder (the folder handle is
 * kept per origin). So a save on the core says where the work already is.
 */

import { toast } from 'sonner';
import { isCoreMode } from '../../core/coreSwitch';
import { collectSaveData } from '../../persistence/collectSaveData';
import { useProjectStore } from '../../store/projectStore';
import { requestNewProject } from './newProjectDialog';

/** On the core, say that the engine keeps the patch, and answer true: there is nothing to save here. */
export function engineKeepsThePatch(): boolean {
    if (!isCoreMode()) return false;
    toast.info('The engine keeps the patch', { id: 'core-save', description: 'Each edit is written to the patch file as it lands; there is nothing to save from here.' });
    return true;
}

/** Save the song into the open project, or offer to make one. */
export function saveProjectNow(): void {
    if (engineKeepsThePatch()) return;
    const { name, handleKey, isSaving, saveProject } = useProjectStore.getState();
    if (!name || !handleKey) {
        // Settings advertises Ctrl+S as "Save Project", so it must DO
        // something. There is nowhere to save yet, so the honest answer is
        // to offer one — and to say, in the dialog, where the work is being
        // kept in the meantime. This used to dispatch an event no listener
        // anywhere subscribed to (UX-INV Q4).
        requestNewProject('save-current');
        return;
    }
    if (isSaving) return;
    void saveProject(collectSaveData())
        .then(() => toast.success('Project saved'))
        .catch((err: Error) => {
            console.error('[Save] Failed:', err);
            toast.error(`Failed to save project: ${err.message}`);
        });
}
