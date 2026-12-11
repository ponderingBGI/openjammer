/**
 * The song this browser kept before the core (the old engine's autosave),
 * brought into the engine in the page once: as a new project whose first
 * version is the import. The old data is read and never changed or removed.
 *
 * What is read: the old canvas the old app saved as it was edited
 * (`openjammer-graph-v2` in local storage), else the backup it wrote when its
 * tab closed (`openjammer-emergency-backup`), and the old arrangement that
 * backup holds. It is made into a patch and its song by the importer the File
 * menu uses for old projects (`../importOld.ts`), with the library's samples
 * and recorded takes where this browser still has them. As there, a path an
 * old file names is never opened, and no input is opened or listened to.
 *
 * Not brought yet: old containers become plain nodes (the page does not make
 * groups), and an old take's picture is not drawn until it is brought into
 * the song again: the page reads a sound's picture with the engine, which
 * runs only once the project is open.
 */

import type { Kind } from '../protocol';
import type { ImportReport } from '../importOld';
import { reportHasGaps } from '../../components/Dialogs/importReportStore';
import { readStart, startText } from './webProjects';
import type { ProjectMeta, ProjectStorage } from './webStorage';

/** Set once the old song was brought in and opened, so it is offered once; the quick half of `oldSongIn`. */
export const IMPORTED = 'openjammer:core-web-imported';
/** The project the old song was made into but not opened, since the person was playing: the `Old song` chip opens it. */
export const CARRIED = 'openjammer:core-web-carried';
const GRAPH = 'openjammer-graph-v2';
const EMERGENCY = 'openjammer-emergency-backup';

/** What an import could not bring, kept in the tab across the reload that opens the new project. */
export const IMPORT_REPORT = 'openjammer:core-web-import-report';

/** A tab's own storage, as `sessionStorage` is. */
export type TabStore = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

function tabStore(): TabStore | null {
    try {
        return sessionStorage;
    } catch {
        return null;
    }
}

const isRecord = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value);

function read(key: string): string | null {
    try {
        return localStorage.getItem(key);
    } catch {
        return null;
    }
}

/** The pairs of a persisted Map (`[[id, value], ...]`), or an array of values, as values. */
function values(list: unknown): unknown[] {
    if (!Array.isArray(list)) return [];
    return list.map((item) => (Array.isArray(item) && item.length === 2 ? item[1] : item));
}

/**
 * The old song, as an old project the importer reads (`graph.nodes`,
 * `graph.edges`), or null when this browser kept none with anything on it.
 * An arrangement with tracks and an empty canvas counts as a song. Reads only.
 */
export function oldSong(get: (key: string) => string | null = read): { name: string; graph: { nodes: unknown[]; edges: unknown[] }; arrangement?: unknown } | null {
    const parse = (text: string | null): unknown => {
        if (!text) return null;
        try {
            return JSON.parse(text);
        } catch {
            return null;
        }
    };
    const backup = parse(get(EMERGENCY));
    const name = isRecord(backup) && typeof backup.projectName === 'string' && backup.projectName.trim() ? backup.projectName.trim() : 'Old song';
    // The old app kept its arrangement only in the backup it wrote as its tab closed.
    const arrangement = isRecord(backup) && isRecord(backup.arrangement) ? { arrangement: backup.arrangement } : {};
    const saved = parse(get(GRAPH));
    const state = isRecord(saved) && isRecord(saved.state) ? saved.state : null;
    const nodes = values(state?.nodes);
    if (nodes.length) return { name, graph: { nodes, edges: values(state?.connections) }, ...arrangement };
    if (isRecord(backup) && Array.isArray(backup.nodes) && backup.nodes.length) return { name, graph: { nodes: backup.nodes, edges: Array.isArray(backup.edges) ? backup.edges : [] }, ...arrangement };
    // A song with an empty canvas is a song too: the old app wrote its backup for it.
    if (isRecord(arrangement.arrangement) && Array.isArray(arrangement.arrangement.tracks) && arrangement.arrangement.tracks.length) return { name, graph: { nodes: [], edges: [] }, ...arrangement };
    return null;
}

/** Whether to offer the old song: there is one, and it was not brought in already. */
export function oldSongWaiting(get: (key: string) => string | null = read): boolean {
    return get(IMPORTED) === null && oldSong(get) !== null;
}

/** Where the old song and its samples are read from: this browser's, unless a test says otherwise. */
export interface OldSongSource {
    /** Reads a key of the old local storage. */
    get?: (key: string) => string | null;
    /** The bytes of a sample of the old library, by its id. */
    sample?: (sampleId: string) => Promise<{ name: string; bytes: Uint8Array } | null>;
    /** The bytes of a sound of the old song (a recorded take), by its asset. */
    sound?: (source: { assetId: string }) => Promise<{ name: string; bytes: Uint8Array } | null>;
    /** Where the report goes for the reload: this tab's `sessionStorage`, unless a test says otherwise. */
    tab?: TabStore | null;
}

/**
 * The old song is brought in, as the project the page opens now: it is not
 * offered again. Resolves to whether that is kept; when it is not (local
 * storage full), the project's own start still says it (`broughtProject`), so
 * none is made again: this mark only spares the page asking its projects.
 * `stays`: the page does not open it unless the mark is kept (a late import),
 * so when it is not, this page still knows the project as the unopened one,
 * and the chip opens it.
 */
export function markImported(stays = false): boolean {
    let kept = false;
    try {
        localStorage.setItem(IMPORTED, String(Date.now()));
        localStorage.removeItem(CARRIED);
        kept = localStorage.getItem(IMPORTED) !== null;
    } catch {
        // Refused (local storage full): not kept.
    }
    if (kept || !stays) carriedHere = null;
    return kept;
}

/**
 * Whether this page can keep that the old song was brought in: a write of the
 * same size as `markImported`'s, taken back at once. Without it a song brought
 * in by itself would be brought in again on every open.
 */
export function canMarkImported(): boolean {
    const probe = `${IMPORTED}?`;
    try {
        localStorage.setItem(probe, String(Date.now()));
        localStorage.removeItem(probe);
        return true;
    } catch {
        return false;
    }
}

/**
 * One page at a time across this browser's tabs (`navigator.locks`): `then`
 * runs once the lock is held, or, when `wait` is false and another tab holds
 * it, at once with `held` false.
 */
export type OneAtATime = (name: string, then: (held: boolean) => Promise<void>, wait?: boolean) => Promise<void>;

/** The lock every import of the old song takes, in every tab. */
export const OLD_SONG_LOCK = 'openjammer:core-web-old-song';

export const pageLock: OneAtATime = async (name, then, wait = false) => {
    const locks = typeof navigator === 'undefined' ? undefined : navigator.locks;
    // Without Web Locks, the projects are asked right before one is made (`bringOldSong`).
    if (!locks) return then(true);
    if (wait) await locks.request(name, () => then(true));
    else await locks.request(name, { ifAvailable: true }, (lock) => then(lock !== null));
};

/**
 * The project this browser's old song was made into, from the projects
 * themselves: its `start.json` says so, and is written before the project is
 * listed, so the two never disagree, and it holds where local storage is full.
 */
export async function broughtProject(storage: ProjectStorage): Promise<ProjectMeta | null> {
    for (const meta of await storage.list()) if (readStart(await storage.readNote(meta.id, 'start.json'))?.oldSong) return meta;
    return null;
}

/**
 * Whether the old song waits, the projects asked as well as local storage
 * (`oldSongWaiting` is the quick half): null when it does not (none, or
 * brought in already), else `kept`, the project made of it and not opened
 * (the chip opens it), or null there when none was made.
 */
export async function oldSongIn(storage: ProjectStorage, waiting: () => boolean = () => oldSongWaiting()): Promise<{ kept: ProjectMeta | null } | null> {
    if (!waiting()) return null;
    const made = await broughtProject(storage);
    if (!made) return { kept: null };
    // Made and opened, its mark in local storage lost or refused: it does not wait.
    return made.id === (carriedProject() ?? carriedHere) ? { kept: made } : null;
}

/** How one import of the old song is asked for. */
export interface BringAsk {
    lock?: OneAtATime;
    /** Wait for another tab's import (the chip, the menu), or stand back (the one that comes by itself). */
    wait?: boolean;
    waiting?: () => boolean;
    /** Asked last, before a project is made: false makes none. */
    mayMake?: () => boolean;
}

/**
 * The old song as a project: the one made of it already, or a new one made
 * now by `make`. Every import takes the one lock and asks the projects once it
 * holds it, so two tabs, or a tab whose mark was not kept, make one project.
 * Null when it no longer waits, when another tab holds the lock and `wait` is
 * false, or when `mayMake` says no. The made project is kept as unopened
 * (`keepCarried`) until the caller opens it (`markImported`).
 */
export async function bringOldSong(storage: ProjectStorage, make: () => Promise<ProjectMeta>, ask: BringAsk = {}): Promise<ProjectMeta | null> {
    let made: ProjectMeta | null = null;
    await (ask.lock ?? pageLock)(
        OLD_SONG_LOCK,
        async (held) => {
            if (!held) return;
            const state = await oldSongIn(storage, ask.waiting);
            if (!state) return;
            if (state.kept) {
                made = state.kept;
                return;
            }
            if (ask.mayMake && !ask.mayMake()) return;
            const meta = await make();
            keepCarried(meta.id);
            made = meta;
        },
        ask.wait ?? true,
    );
    return made;
}

let bringing: Promise<ProjectMeta | null> | null = null;

/**
 * One import of the old song at a time in this page: the one that comes by
 * itself (`webCoreMode.ts`), the `Old song` chip and the File menu all ask
 * through here, and an ask while one is under way gets that one's project,
 * not a second. Once it ends, failed or not, the next ask runs again.
 */
export function bringOldSongOnce(run: () => Promise<ProjectMeta | null>): Promise<ProjectMeta | null> {
    bringing ??= run().finally(() => {
        bringing = null;
    });
    return bringing;
}

/** The project made of the old song and not opened, as this page knows it where local storage refused it. */
let carriedHere: string | null = null;

/** The old song was made into project `id`, which is not open: the chip opens it rather than making another. */
export function keepCarried(id: string): void {
    carriedHere = id;
    try {
        localStorage.setItem(CARRIED, id);
    } catch {
        // On the next open it counts as opened (`oldSongIn`): the project stays in the list, never made again.
    }
}

/** The project the old song was made into and not opened, if any. */
export function carriedProject(get: (key: string) => string | null = read): string | null {
    return get(CARRIED);
}

/**
 * Make a new project of the old song: its patch, layout and song as the
 * project's start (`start.json`), its samples and takes in the project's
 * folder. Resolves to the new project; the caller opens it, and marks the
 * old song brought in once it does (`markImported`). What could not come is
 * kept in the tab for the project to show when it opens (`importReportFor`).
 */
export async function importOldSong(storage: ProjectStorage, kinds: ReadonlyMap<string, Kind>, from: OldSongSource = {}): Promise<ProjectMeta> {
    const old = oldSong(from.get);
    if (!old) throw new Error('this browser kept no old song');
    const { importOldProject } = await import('../importOld');
    const library = from.sample && from.sound ? null : await import('../coreImport');
    const sample = from.sample ?? library!.librarySample;
    const sound = from.sound ?? library!.librarySound;
    const made = await importOldProject(old, kinds, { sample, sound });
    const text = (lines: readonly string[]) => (lines.length ? `${lines.join('\n')}\n` : '');
    // Listed once whole: a tab that opens meanwhile never opens it without its start, nor starts its log.
    // Its start says it is the old song's (`broughtProject`): the project is never listed without that.
    const meta = await storage.create(old.name, async (id) => {
        for (const blob of made.blobs) await storage.writeBlob(id, blob.hash, blob.bytes);
        await storage.writeNote(id, 'start.json', startText({ patch: text(made.patch), layout: text(made.layout), summary: 'Imported', ...(made.song.length ? { song: text(made.song) } : {}), oldSong: true }));
    });
    // What did not come is said once the project opens (`importReportFor`), as the File menu's import says it.
    if (reportHasGaps(made.report)) {
        try {
            (from.tab === undefined ? tabStore() : from.tab)?.setItem(IMPORT_REPORT, JSON.stringify({ id: meta.id, report: made.report }));
        } catch {
            console.warn('[core] what the import could not bring was not kept for the project:', made.report.lost.length + made.report.dropped.length + made.report.refused.length, 'parts');
        }
    }
    const left = made.groups.length;
    if (left) console.info(`[core] ${left} old container${left === 1 ? '' : 's'} came in as plain nodes: the page does not make groups yet`);
    return meta;
}

/** The report of the import that made project `id`, once: taken out of the tab as it is read. */
export function importReportFor(id: string, tab: TabStore | null = tabStore()): ImportReport | null {
    try {
        const text = tab?.getItem(IMPORT_REPORT);
        if (!text) return null;
        const kept = JSON.parse(text) as { id?: unknown; report?: ImportReport };
        if (kept.id !== id) return null;
        tab?.removeItem(IMPORT_REPORT);
        return kept.report ?? null;
    } catch {
        return null;
    }
}
