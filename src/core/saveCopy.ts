/** A copy of the open project in a folder of its own: the patch, its layout, its song and its sounds. */

import { toast } from 'sonner';
import { useCoreRuntime } from './coreRuntime';
import { inDesktopCore } from './coreSwitch';
import { exportDesktopProject } from './desktopBridge';
import { oneAtATime } from './oneAtATime';

const code = () => import('./coreExport');

/**
 * The browser opens a folder picker, which must come within the press: have the
 * code in hand before that. A head start that fails is no error yet: the copy asks for it again, and says so.
 */
export function readySaveCopy(): void {
    if (!inDesktopCore()) void code().catch(() => {});
}

/**
 * What a plugin holds beyond its parameters is in the patch a moment after it
 * changed: ask before anything is copied, and say which plugins did not
 * answer, so a copy never reads as whole when it is not.
 */
async function keepPlugins(): Promise<string> {
    const { savePluginStates } = await import('./corePlugins');
    const { failed, unreachable } = await savePluginStates();
    if (unreachable) return ' The engine is not connected, so the newest plugin settings may not be in it.';
    return failed.length ? ` The settings of ${failed.map(({ node }) => node).join(', ')} did not come, so the copy holds their earlier ones.` : '';
}

async function onDesktop(): Promise<void> {
    const unkept = await keepPlugins();
    const folder = await exportDesktopProject();
    if (!folder) return;
    if (unkept) toast.warning('Copy saved, except some plugin settings', { description: `${folder}.${unkept}` });
    else toast.success('Copy saved', { description: folder });
}

async function inPage(): Promise<void> {
    const session = useCoreRuntime.getState().binding?.session;
    if (!session || session.status !== 'live') {
        toast.error('The engine is not connected, so there is nothing to copy yet.');
        return;
    }
    const { collectProject, downloadProjectFile, folderPicker, freeFolderName, writeProjectFolder } = await code();
    // The picker opens first, while the press still counts as the person's own.
    const parent = await folderPicker()?.({ mode: 'readwrite', id: 'oj-export' }) ?? null;
    // Never over an earlier copy: `OpenJammer patch 2` beside it, its patch named to match.
    const name = parent ? await freeFolderName(parent, 'OpenJammer patch') : 'OpenJammer patch';
    const unkept = await keepPlugins();
    const project = await collectProject(session, name);
    const gone = project.missing.length;
    const lacking = (gone ? ` ${gone} sample${gone === 1 ? ' was' : 's were'} not on the engine and ${gone === 1 ? 'is' : 'are'} not included.` : '') + unkept;
    if (parent) {
        await writeProjectFolder(parent, name, project);
        const song = project.files.some((file) => file.path.endsWith('.oj.song')) ? ', its song' : '';
        toast.success('Copy saved', { description: `“${name}” holds the patch, its layout${song} and its samples.${lacking}` });
        return;
    }
    // No folder chooser in this browser: the patch and its layout as files.
    const texts = project.files.filter((file) => !file.path.includes('/'));
    for (const file of texts) downloadProjectFile(file);
    const blobs = project.files.length - texts.length;
    toast.success('Copy saved', {
        description: blobs
            ? `This browser cannot write a folder, so the ${blobs} sample${blobs === 1 ? '' : 's'} it plays stayed behind. Chrome or Edge exports them too.${lacking}`
            : `Downloaded the patch, its layout and its song, if it has one.${lacking}`,
    });
}

/** Two copies at once would pick the same free folder name: one at a time. */
export const saveCopy = oneAtATime(async () => {
    try {
        await (inDesktopCore() ? onDesktop() : inPage());
    } catch (error) {
        if ((error as DOMException).name === 'AbortError') return;
        console.error('Failed to save a copy:', error);
        toast.error('The copy was not saved', { description: (error as Error).message });
    }
});
