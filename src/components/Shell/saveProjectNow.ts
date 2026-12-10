/**
 * Ctrl/Cmd+S and File ▸ Save Project: write this song into its project folder,
 * or ask for a folder when there is none yet.
 *
 * On the core (`?core=1`) the engine writes the patch as each edit lands, and
 * what the graph store holds is only its projection: written through the
 * project store it would land in an old project's folder (the folder handle is
 * kept per origin). So a save on the core asks each plugin node to keep its
 * state (`save <node>`) and says where the work already is.
 */

import { toast } from 'sonner';
import { inWebCore, isCoreMode } from '../../core/coreSwitch';
import { savePluginStates } from '../../core/corePlugins';
import { collectSaveData } from '../../persistence/collectSaveData';
import { useProjectStore } from '../../store/projectStore';
import { requestNewProject } from './newProjectDialog';

/**
 * On the core, save what only the plugins hold (their own settings, beyond
 * their parameters) as each plugin node's state, and say that the engine keeps
 * the rest; answer true. Each edit is on disk already, so the plugins are the
 * one thing a save still has to ask for (`save <node>`).
 */
export function engineKeepsThePatch(): boolean {
    if (!isCoreMode()) return false;
    // The engine in the page keeps every edit and its versions by itself: there is nothing to save, and nothing to say.
    if (inWebCore()) return true;
    void savePluginStates().then(({ saved, failed, unreachable }) => {
        if (unreachable) {
            toast.warning('Not saved: the engine is not connected', { id: 'core-save', description: 'Each edit it took is in the patch already. Plugin settings are kept once it is back: save again then.' });
            return;
        }
        const kept = saved.length ? `${saved.length} plugin${saved.length === 1 ? '’s settings' : 's’ settings'} kept with it.` : '';
        if (failed.length) {
            toast.warning('Saved, except some plugins', { id: 'core-save', description: failed.map((f) => `${f.node}: ${f.why}`).join('\n') });
            return;
        }
        toast.success('Saved', { id: 'core-save', description: `The engine writes each edit to the patch as it lands. ${kept}`.trim() });
    });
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
