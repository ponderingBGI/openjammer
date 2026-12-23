/**
 * The name an exported song starts with. The project's name is the engine's or
 * the app's to say: a page keeps it with the project (`useWebProject`), the
 * desktop app names the patch it serves. A project nobody named is `Untitled`
 * in both, and an engine behind a door names none: then it is the song's name.
 */

import { patchName } from '../../core/coreStatusView';
import { useCoreRuntime } from '../../core/coreRuntime';
import { inWebCore } from '../../core/coreSwitch';
import { useWebProject } from '../../core/web/webProjectStore';

const UNNAMED = 'Untitled';

export function exportName(songName: string): string {
    const project = inWebCore()
        ? useWebProject.getState().name
        : patchName(useCoreRuntime.getState().engine?.patch ?? '').replace(/\.oj$/, '');
    return project && project !== UNNAMED ? project : songName;
}
