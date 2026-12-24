/** The name this browser keeps things under that belong to one patch. */

import { useCoreRuntime } from './coreRuntime';
import { inWebCore } from './coreSwitch';

/** Where the engine in a page keeps the project it opens (`web/webProjects.ts` `REMEMBERED`). */
const WEB_PROJECT = 'openjammer:core-web-project';

/**
 * The patch's file where the app knows it (the desktop app's engine), the
 * project in a page, or one for every patch an engine serves behind a door
 * (whose address changes each time it is served).
 */
export function patchKey(patch: string | undefined, web: boolean, project: string | null): string {
    if (patch) return `file:${patch}`;
    if (web) return `page:${project ?? ''}`;
    return 'door';
}

/** The key of the patch that is open. A page that goes to another project already remembers that one: ask before. */
export function openPatchKey(): string {
    let project: string | null = null;
    try {
        // The tab's own first: another tab may have opened another since.
        project = sessionStorage.getItem(WEB_PROJECT) ?? localStorage.getItem(WEB_PROJECT);
    } catch {
        // No storage for this page: nothing is kept either.
    }
    return patchKey(useCoreRuntime.getState().engine?.patch, inWebCore(), project);
}
