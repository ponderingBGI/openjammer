/**
 * The interface on an engine that runs in this page (`?core=web`, and a
 * browser page's default when the build holds the engine). The engine
 * starts (`webCore.ts`), and the same session and graph binding as for an
 * engine on the computer are attached to it, over a channel in the page.
 */

import { logger } from '../../utils/log';
import { openCoreMode, type CoreGraphBinding } from '../coreGraph';
import type { Kind } from '../protocol';
import { startWebCore, type WebCore } from './webCore';
import { bringOldSongOnce, canMarkImported, carriedProject, importOldSong, keepCarried, markImported, oldSongWaiting } from './webImportOld';
import { useWebProject } from './webProjectStore';
import { rememberProject } from './webProjects';
import { opfsStorage, type ProjectMeta, type ProjectStorage } from './webStorage';

const log = logger('core');

/** The page's engine and the binding on it, once both are up. */
export async function startWebCoreMode(): Promise<{ core: WebCore; binding: CoreGraphBinding }> {
    let up: (page: OpenPage) => void = () => {};
    const opened = new Promise<OpenPage>((resolve) => (up = resolve));
    const core = await startWebCore(undefined, (kinds) => carryOldSong(kinds, opened));
    for (const problem of core.problems) log.warn(`the engine in this page left something out: ${problem}`);
    // `url` names no address: the engine is reached through `socket`.
    const { binding, connected } = openCoreMode({ url: 'page:', word: core.word }, core.socket);
    await connected;
    up(core);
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

/** How long the engine's start waits for the old song before it opens what it has. */
export const CARRY_WAIT_MS = 3000;

/** The page once its project is open: whether the person may have heard it or changed it. */
export type OpenPage = Pick<WebCore, 'acted'>;

/** What the carry-over is made of: this browser's, unless a test says otherwise. */
export interface CarryParts {
    waiting(): boolean;
    storage(): Promise<ProjectStorage>;
    bring(storage: ProjectStorage, kinds: ReadonlyMap<string, Kind>): Promise<ProjectMeta>;
    lock: OneAtATime;
    /** The project the engine's start opens. */
    remember(id: string): void;
    /** Resolves after `ms`. */
    wait(ms: number): Promise<void>;
}

const pageParts: CarryParts = {
    waiting: () => oldSongWaiting(),
    storage: opfsStorage,
    bring: (storage, kinds) => importOldSong(storage, kinds),
    lock: pageLock,
    remember: rememberProject,
    wait: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
};

/**
 * A returning visitor's work: the song this browser kept on the old engine is
 * brought in by itself the first time the page's engine opens, once, with the
 * importer of Import Old Song (`webImportOld.ts`). It runs before the project
 * is chosen (`startWebCore`'s `before`), so the page opens on it: no example
 * first, no reload, and no first project made of the example.
 *
 * When it takes longer than {@link CARRY_WAIT_MS} (slow storage, many sounds)
 * the page opens what it has and the import goes on. When it ends, the page
 * switches to it only if the person neither heard nor changed anything yet;
 * else nothing moves under their hands: the project stays made, unopened, and
 * the `Old song` chip opens it when they choose (and the next open opens it,
 * rather than making another). The old data is only read. The chip and the
 * File menu share this one import (`bringOldSongOnce`): a click meanwhile
 * opens the project it makes, not a second one.
 *
 * It is not brought in by itself when the page cannot keep that it was
 * (local storage full: it would come again on every open), when another tab
 * is bringing it in, when the page may keep no files, or when it fails:
 * nothing changes and the chip stays, to try again.
 *
 * Resolves, for the start, to `opened` (the page opens the old song),
 * `later` (it may still come), or `none`.
 */
export async function carryOldSong(kinds: () => Promise<ReadonlyMap<string, Kind>>, opened: Promise<OpenPage>, parts: CarryParts = pageParts): Promise<'opened' | 'later' | 'none'> {
    if (!parts.waiting()) return 'none';
    const brought = (async () => {
        let made: ProjectMeta | null = null;
        await parts.lock('openjammer:core-web-old-song', async (held) => {
            // Another tab may be bringing it in, or have brought it in already.
            if (!held || !parts.waiting()) return;
            try {
                const into = await parts.storage();
                // Made on an earlier open while the person played: that one opens, no second is made.
                const carried = carriedProject();
                const kept = carried ? (await into.list()).find((p) => p.id === carried) : undefined;
                if (kept) {
                    made = kept;
                    return;
                }
                // Unless the page can keep that it was brought in, it would be brought in again on every open.
                if (!canMarkImported()) {
                    log.warn('the old song was not brought in by itself: this page cannot keep that it was (its local storage is full); the Old song chip brings it in');
                    return;
                }
                made = await bringOldSongOnce(async () => parts.bring(into, await kinds()));
            } catch (error) {
                log.warn(`the old song was not brought in: ${error instanceof Error ? error.message : String(error)}`);
            }
        });
        return made as ProjectMeta | null;
    })();
    const first = await Promise.race([brought, parts.wait(CARRY_WAIT_MS).then(() => 'late' as const)]);
    if (first === null) return 'none';
    if (first !== 'late') {
        parts.remember(first.id);
        if (!markImported()) log.warn('the old song is open, but this page could not keep that it was brought in');
        return 'opened';
    }
    void brought.then(async (made) => {
        // Brought in and opened meanwhile by the chip or the File menu (they share the one import).
        if (!made || !parts.waiting()) return;
        keepCarried(made.id);
        const page = await opened;
        const open = useWebProject.getState().actions?.open;
        if (page.acted() || !open) {
            log.info('the old song was brought in while the page played: the Old song chip opens it');
            return;
        }
        // The page moves only once it is kept that the song came in, else it would come again on the next open.
        if (!markImported()) {
            log.warn('the old song was brought in, but this page could not keep that it was: the Old song chip opens it');
            return;
        }
        await open(made.id).catch((error: unknown) => log.warn(`the old song was brought in but not opened: ${error instanceof Error ? error.message : String(error)}`));
    });
    return 'later';
}
