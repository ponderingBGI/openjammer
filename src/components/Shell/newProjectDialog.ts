/**
 * The one door to "start a new project", for the songs' sheets, the keys and
 * the field. One is made at once, under a made-up name: in the
 * desktop app a folder in Documents/OpenJammer, else in the page. An engine behind a door serves the one patch it was started on.
 */

import { toast } from 'sonner';
import { inDesktopCore, inWebCore } from '../../core/coreSwitch';
import { useWebProject } from '../../core/web/webProjectStore';
import { patchName } from '../../core/coreStatusView';
import { askDesktopProject, newDesktopStarter } from '../../core/desktopBridge';
import { comesOn, goesOnAlone } from '../../core/setList';

/** Ask the desktop app for a project in the system's chooser; say it when that fails. */
export function askDesktopProjectOrSay(): void {
    void opened(goOn(askDesktopProject));
}

/** Say that the app did not open a project, and why. */
export function notOpened(err: unknown): void {
    toast.error('The project could not be opened', { description: err instanceof Error ? err.message : String(err) });
}

/** Whether it opened. What kept it is said. */
export const opened = (opening: Promise<unknown>): Promise<boolean> => opening.then((is) => is !== false, (err: unknown) => {
    notOpened(err);
    return false;
});

/** Open the project that the app finds or makes. An engine that runs goes on to it, so what plays rings out; else the app starts one for it. */
async function goOn(find: (serve: boolean) => Promise<string | null>): Promise<boolean> {
    const alone = goesOnAlone();
    const patch = await find(!alone);
    return !alone || patch === null || comesOn({ id: patch, name: patchName(patch).replace(/\.oj$/, '') });
}

/** A new project of a starter set, or a plain one (`song`), in the desktop app. */
export const openNewDesktop = (starter: string): Promise<boolean> => opened(goOn((serve) => newDesktopStarter(starter, serve)));

/** Start a new project, where this page's engine can make one. */
export function requestNewProject(): Promise<boolean> {
    if (inDesktopCore()) return openNewDesktop('song');
    // The engine in the page: a new project is made at once, under a made-up name, and opened.
    const actions = inWebCore() ? useWebProject.getState().actions : null;
    return actions ? opened(actions.create()) : Promise.resolve(false);
}
