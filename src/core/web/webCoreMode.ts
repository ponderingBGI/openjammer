/**
 * The interface on an engine that runs in this page (`?core=web`, and a
 * browser page's default when the build holds the engine). The engine
 * starts (`webCore.ts`), and the same session and graph binding as for an
 * engine on the computer are attached to it, over a channel in the page.
 */

import { logger } from '../../utils/log';
import { openCoreMode, type CoreGraphBinding } from '../coreGraph';
import { startWebCore, type WebCore } from './webCore';
import { oldSongWaiting } from './webImportOld';
import { useWebProject } from './webProjectStore';

const log = logger('core');

/** The page's engine and the binding on it, once both are up. */
export async function startWebCoreMode(): Promise<{ core: WebCore; binding: CoreGraphBinding }> {
    const core = await startWebCore();
    for (const problem of core.problems) log.warn(`the engine in this page left something out: ${problem}`);
    // `url` names no address: the engine is reached through `socket`.
    const { binding, connected } = openCoreMode({ url: 'page:', word: core.word }, core.socket);
    await connected;
    void carryOldSong(core.project.readOnly);
    return { core, binding };
}

/** Where a page takes the one lock that lets it bring the old song in: every tab of this origin, `navigator.locks`. */
type OneAtATime = (name: string, then: (held: boolean) => Promise<void>) => Promise<void>;

const pageLock: OneAtATime = async (name, then) => {
    const locks = typeof navigator === 'undefined' ? undefined : navigator.locks;
    // Without Web Locks two first tabs may both bring it in: a second project, nothing lost.
    if (!locks) return then(true);
    await locks.request(name, { ifAvailable: true }, (lock) => then(lock !== null));
};

/**
 * A returning visitor's work: the song this browser kept on the old engine is
 * brought in by itself the first time the page's engine opens, once, with the
 * importer of Import Old Song (`webImportOld.ts`); the page then opens it, and
 * says what did not come. The old data is only read. Not in a read-only tab
 * (the tab that holds the project did it), nor where the page may keep no
 * files; when it fails the `Old song` chip stays, to try again. Resolves to
 * whether it was brought in. Exported for its tests.
 */
export async function carryOldSong(readOnly: boolean, lock: OneAtATime = pageLock, waiting: () => boolean = oldSongWaiting): Promise<boolean> {
    const { oldSong, actions } = useWebProject.getState();
    if (readOnly || !oldSong || !actions) return false;
    let brought = false;
    await lock('openjammer:core-web-old-song', async (held) => {
        // Another tab may have brought it in since this one opened.
        if (!held || !waiting()) return;
        try {
            await actions.importOld();
            brought = true;
        } catch (error) {
            log.warn(`the old song was not brought in: ${error instanceof Error ? error.message : String(error)}`);
        }
    });
    return brought;
}
