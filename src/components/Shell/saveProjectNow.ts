/**
 * Ctrl/Cmd+S and File ▸ Save Project.
 *
 * The engine writes the patch as each edit lands, and what the graph store
 * holds is only its projection. So a save asks each plugin node to keep its
 * state (`save <node>`), the one thing a save still has to ask for, and says
 * where the work already is. The engine in the page keeps every edit and its
 * versions by itself: there is nothing to save, and nothing to say.
 */

import { toast } from 'sonner';
import { inWebCore } from '../../core/coreSwitch';
import { savePluginStates } from '../../core/corePlugins';

/** Save what only the plugins hold (their own settings, beyond their parameters) as each plugin node's state. */
export function saveProjectNow(): void {
    if (inWebCore()) return;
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
}
