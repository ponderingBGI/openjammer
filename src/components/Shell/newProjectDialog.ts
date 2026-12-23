/**
 * The one door to "start a new project", called from File ▸ New Project…
 * and the Ctrl+K palette. In the desktop app a project is a folder the app
 * serves, chosen in the system's chooser; the engine in the page makes one at
 * once. An engine behind a door serves the one patch it was started on.
 */

import { toast } from 'sonner';
import { inDesktopCore, inWebCore } from '../../core/coreSwitch';
import { useWebProject } from '../../core/web/webProjectStore';
import { askDesktopProject, type DesktopProjectChoice } from '../../core/desktopBridge';

/** Ask the desktop app for a project in the system's chooser; say it when that fails. */
export function askDesktopProjectOrSay(choice: DesktopProjectChoice): void {
    askDesktopProject(choice).catch((err: unknown) => {
        toast.error('The project could not be opened', { description: err instanceof Error ? err.message : String(err) });
    });
}

/** Start a new project, where this page's engine can make one. */
export function requestNewProject(): void {
    if (inDesktopCore()) {
        askDesktopProjectOrSay('new');
        return;
    }
    // The engine in the page: a new project is made at once, under a made-up name, and opened.
    const actions = inWebCore() ? useWebProject.getState().actions : null;
    actions?.create().catch((err: unknown) => console.warn('[core] no new project:', err));
}
