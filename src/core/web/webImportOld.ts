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
import { startText } from './webProjects';
import type { ProjectMeta, ProjectStorage } from './webStorage';

/** Set once the old song was brought in and opened, so it is offered once. */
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
 * storage full), it is offered again next time, and a second import makes a
 * second project, nothing lost.
 */
export function markImported(): boolean {
    try {
        localStorage.setItem(IMPORTED, String(Date.now()));
        localStorage.removeItem(CARRIED);
        return localStorage.getItem(IMPORTED) !== null;
    } catch {
        return false;
    }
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

let bringing: Promise<ProjectMeta> | null = null;

/**
 * One import of the old song at a time in this page: the one that comes by
 * itself (`webCoreMode.ts`), the `Old song` chip and the File menu all ask
 * through here, and an ask while one is under way gets that one's project,
 * not a second. Once it ends, failed or not, the next ask runs again.
 */
export function bringOldSongOnce(run: () => Promise<ProjectMeta>): Promise<ProjectMeta> {
    bringing ??= run().finally(() => {
        bringing = null;
    });
    return bringing;
}

/** The old song was made into project `id`, which is not open: the chip opens it rather than making another. */
export function keepCarried(id: string): void {
    try {
        localStorage.setItem(CARRIED, id);
    } catch {
        // The chip brings it in again: a second project, nothing lost.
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
    const meta = await storage.create(old.name, async (id) => {
        for (const blob of made.blobs) await storage.writeBlob(id, blob.hash, blob.bytes);
        await storage.writeNote(id, 'start.json', startText({ patch: text(made.patch), layout: text(made.layout), summary: 'Imported', ...(made.song.length ? { song: text(made.song) } : {}) }));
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
