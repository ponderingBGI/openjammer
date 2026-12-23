/**
 * The name an exported song starts with. The project's name is the engine's or
 * the app's to say: a page keeps it with the project (`useWebProject`), the
 * desktop app names the patch it serves. Where nobody chose that name, or an
 * engine behind a door says none, it is the song's own name.
 */

import { patchName } from '../../core/coreStatusView';
import { useCoreRuntime } from '../../core/coreRuntime';
import { inWebCore } from '../../core/coreSwitch';
import { useWebProject } from '../../core/web/webProjectStore';

/** The names a project gets by itself: the first one, and in a page each later one (`webCore.ts`). */
const MADE_UP = /^Untitled$/;
const MADE_UP_IN_PAGE = /^(Untitled|Song \d+)$/;

export function exportName(songName: string): string {
    const web = inWebCore();
    const project = web
        ? useWebProject.getState().name
        : patchName(useCoreRuntime.getState().engine?.patch ?? '').replace(/\.oj$/, '');
    return project && !(web ? MADE_UP_IN_PAGE : MADE_UP).test(project) ? project : songName;
}
