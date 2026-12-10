/**
 * The song this browser kept before the core (the old engine's autosave),
 * brought into the engine in the page once: as a new project whose first
 * version is the import. The old data is read and never changed or removed.
 *
 * What is read: the old canvas the old app saved as it was edited
 * (`openjammer-graph-v2` in local storage), else the backup it wrote when its
 * tab closed (`openjammer-emergency-backup`). It is made into a patch by the
 * importer the File menu uses for old projects (`../importOld.ts`), with the
 * library's samples where this browser still has them.
 *
 * Not brought yet: old containers become plain nodes (the page does not make
 * groups); the old arrangement (the song) waits for the song in the page.
 */

import type { Kind } from '../protocol';
import { startText } from './webProjects';
import type { ProjectMeta, ProjectStorage } from './webStorage';

/** Set once the old song was brought in, so it is offered once. */
export const IMPORTED = 'openjammer:core-web-imported';
const GRAPH = 'openjammer-graph-v2';
const EMERGENCY = 'openjammer-emergency-backup';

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
 * Reads only.
 */
export function oldSong(get: (key: string) => string | null = read): { name: string; graph: { nodes: unknown[]; edges: unknown[] } } | null {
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
    const saved = parse(get(GRAPH));
    const state = isRecord(saved) && isRecord(saved.state) ? saved.state : null;
    const nodes = values(state?.nodes);
    if (nodes.length) return { name, graph: { nodes, edges: values(state?.connections) } };
    if (isRecord(backup) && Array.isArray(backup.nodes) && backup.nodes.length) return { name, graph: { nodes: backup.nodes, edges: Array.isArray(backup.edges) ? backup.edges : [] } };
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
}

/**
 * Make a new project of the old song: its patch and layout as the project's
 * start (`start.json`), its samples in the project's folder. Resolves to the
 * new project; the caller opens it. Marks the old song brought in.
 */
export async function importOldSong(storage: ProjectStorage, kinds: ReadonlyMap<string, Kind>, from: OldSongSource = {}): Promise<ProjectMeta> {
    const old = oldSong(from.get);
    if (!old) throw new Error('this browser kept no old song');
    const { importOldProject } = await import('../importOld');
    const sample = from.sample ?? (await import('../coreImport')).librarySample;
    const made = await importOldProject(old, kinds, { sample });
    const meta = await storage.create(old.name);
    for (const blob of made.blobs) await storage.writeBlob(meta.id, blob.hash, blob.bytes);
    const text = (lines: readonly string[]) => (lines.length ? `${lines.join('\n')}\n` : '');
    await storage.writeNote(meta.id, 'start.json', startText({ patch: text(made.patch), layout: text(made.layout), summary: 'Imported' }));
    try {
        localStorage.setItem(IMPORTED, String(Date.now()));
    } catch {
        // Offered again next time; bringing it in twice makes a second project, nothing is lost.
    }
    const left = made.groups.length;
    if (left) console.info(`[core] ${left} old container${left === 1 ? '' : 's'} came in as plain nodes: the page does not make groups yet`);
    return meta;
}
