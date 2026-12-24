/**
 * Where the page keeps its projects: the origin private file system (OPFS),
 * one folder a project, named by an id this page makes (`p` and 16 hex
 * digits), never by its name or by anything a patch says. A project's folder
 * holds `meta.json` (its name and when it was made and last opened), `log`
 * (its stamped lines, `webLog.ts`), `steps` (every step it came by,
 * `webSteps.ts`), `blobs/` (the bytes of its sounds, one file each, named
 * by the SHA-256 of its bytes and checked against it when read), `library.json`
 * (the blobs kept for the library though no input names them) and, for a
 * project made from an old one, `start.json` (the patch it starts from).
 *
 * Every write goes through `createWritable`, which writes beside the file and
 * puts it in place on `close`: a tab closed or a page that crashes in the
 * middle of a write leaves the file as it was before that write.
 */

/** A project as the page lists it. */
export interface ProjectMeta {
    id: string;
    name: string;
    created: number;
    opened: number;
    /** The person gave it its name. */
    named?: true;
    /** When it was thrown away: it is kept a while longer, unlisted, to be brought back. */
    thrown?: number;
}

/** What the page needs of its storage: OPFS, or a stand-in in tests. */
export interface ProjectStorage {
    /** Every project, the last opened first. */
    list(): Promise<ProjectMeta[]>;
    /** Those thrown away and not erased yet, the last thrown first. */
    thrown(): Promise<ProjectMeta[]>;
    /** Throw a project away, or with `false` bring it back. All of it stays. */
    throwAway(id: string, away?: boolean): Promise<void>;
    /** Erase a project with all it holds. */
    erase(id: string): Promise<void>;
    /**
     * A new project. What `fill` writes into it (its blobs, its notes) is
     * there before the project is listed: until then no tab opens it half made.
     */
    create(name: string, fill?: (id: string) => Promise<void>): Promise<ProjectMeta>;
    /** Say a project was opened now. */
    touch(meta: ProjectMeta): Promise<ProjectMeta>;
    /** A project's log, as text. */
    read(id: string): Promise<string>;
    /** Add whole lines to a project's log: all of them, or (when it throws) none. */
    append(id: string, text: string): Promise<void>;
    /** Replace a project's log, whole or (when it throws) not at all. */
    rewrite(id: string, text: string): Promise<void>;
    /** Give a project another name. */
    rename(meta: ProjectMeta, name: string): Promise<ProjectMeta>;
    /** The steps a project came by, as text; empty when there are none. Throws when they are there but cannot be read. */
    readSteps(id: string): Promise<string>;
    /** Add whole lines to a project's steps: all of them, or (when it throws) none. */
    appendSteps(id: string, text: string): Promise<void>;
    /** The versions a page kept before there were steps, as text; empty when there are none. */
    readVersions(id: string): Promise<string>;
    /** A small file of the project by its fixed name (`start.json`, `library.json`); empty when there is none. Throws when it is there but cannot be read. */
    readNote(id: string, name: NoteName): Promise<string>;
    writeNote(id: string, name: NoteName, text: string): Promise<void>;
    /** The blobs the project holds, by hash, with their sizes. */
    listBlobs(id: string): Promise<Map<string, number>>;
    /** A blob's bytes, or null when the project does not hold it. */
    readBlob(id: string, hash: string): Promise<Uint8Array | null>;
    /** Keep a blob's bytes under its hash, whole or (when it throws) not at all. The caller checked the hash. */
    writeBlob(id: string, hash: string, bytes: Uint8Array): Promise<void>;
    deleteBlob(id: string, hash: string): Promise<void>;
    /** Remove what writes cut short left (`<hash>.part`). Only the tab that holds the project calls it. */
    tidyBlobs(id: string): Promise<void>;
}

/** The small files a project may have besides its log and steps. */
export type NoteName = 'start.json' | 'library.json';

const HASH = /^[0-9a-f]{64}$/;

/** Whether a word is a blob's name in a project's folder: its hash, 64 small hex digits. */
export function isBlobHash(hash: string): boolean {
    return HASH.test(hash);
}

const ID = /^p[0-9a-f]{16}$/;
const ROOT = 'openjammer-core';
const PROJECTS = 'projects';
/** The longest name kept. */
const NAME_MAX = 80;

/** Whether a word is a project's id, as this page makes them. */
export function isProjectId(id: string): boolean {
    return ID.test(id);
}

/** A new project id. */
export function newProjectId(): string {
    const bytes = new Uint8Array(8);
    crypto.getRandomValues(bytes);
    return `p${[...bytes].map((b) => b.toString(16).padStart(2, '0')).join('')}`;
}

/** A name as it is kept: one line, no control characters, not too long, never empty. */
export function cleanName(name: string): string {
    // eslint-disable-next-line no-control-regex
    const clean = name.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, NAME_MAX).trim();
    return clean || 'Untitled song';
}

function readMeta(id: string, text: string): ProjectMeta | null {
    try {
        const meta = JSON.parse(text) as Partial<ProjectMeta>;
        if (typeof meta.name !== 'string') return null;
        const time = (t: unknown) => (typeof t === 'number' && Number.isFinite(t) ? t : 0);
        return { id, name: cleanName(meta.name), created: time(meta.created), opened: time(meta.opened), ...(meta.named === true ? { named: true } : {}), ...(time(meta.thrown) ? { thrown: time(meta.thrown) } : {}) };
    } catch {
        return null;
    }
}

/** Newest opened first; the newest made breaks a tie. */
export function byOpened(a: ProjectMeta, b: ProjectMeta): number {
    return b.opened - a.opened || b.created - a.created;
}

/**
 * A file's text, empty when there is no such file. Any other failure is
 * thrown: a file that is there but cannot be read now is not an empty one, and
 * whoever reads it must not write over it as if it were.
 */
async function readIfThere(dir: FileSystemDirectoryHandle, name: string): Promise<string> {
    let file: FileSystemFileHandle;
    try {
        file = await dir.getFileHandle(name);
    } catch (error) {
        if ((error as { name?: unknown } | null)?.name === 'NotFoundError') return '';
        throw error;
    }
    return (await file.getFile()).text();
}

/** The page's OPFS, or why it cannot be had (a private window, storage turned off). */
export async function opfsStorage(): Promise<ProjectStorage> {
    const storage = (globalThis.navigator as Navigator | undefined)?.storage;
    if (!storage?.getDirectory) throw new Error('this browser keeps no files for a page');
    const projects = await storage.getDirectory()
        .then((root) => root.getDirectoryHandle(ROOT, { create: true }))
        .then((own) => own.getDirectoryHandle(PROJECTS, { create: true }))
        // A private window has the call and refuses it, in words that help nobody
        // (WebKit: "an unknown transient reason (e.g. out of memory)").
        .catch((cause: unknown) => { throw new Error('this window keeps no files for a page. A private window may be why', { cause }); });
    // A file is written whole or not at all; a browser without that cannot keep a project safely.
    const probe = await projects.getFileHandle('.probe', { create: true });
    if (typeof (probe as { createWritable?: unknown }).createWritable !== 'function') throw new Error('this browser cannot write a page’s files safely');

    const folder = (id: string, create = false) => {
        if (!isProjectId(id)) throw new Error('not a project of this page');
        return projects.getDirectoryHandle(id, { create });
    };
    const write = async (file: FileSystemFileHandle, text: string | Uint8Array, append: boolean) => {
        const writable = await file.createWritable({ keepExistingData: append });
        try {
            if (append) await writable.seek((await file.getFile()).size);
            await writable.write(text as FileSystemWriteChunkType);
            await writable.close();
        } catch (error) {
            // Nothing of this write is put in place.
            await writable.abort().catch(() => undefined);
            throw error;
        }
    };
    const note = (name: NoteName) => {
        if (name !== 'start.json' && name !== 'library.json') throw new Error('not a file of a project');
        return name;
    };
    const blobFolder = async (id: string, create: boolean) => (await folder(id)).getDirectoryHandle('blobs', { create });
    const putMeta = async (meta: ProjectMeta) => {
        const dir = await folder(meta.id, true);
        await write(await dir.getFileHandle('meta.json', { create: true }), JSON.stringify({ name: meta.name, created: meta.created, opened: meta.opened, named: meta.named, thrown: meta.thrown }), false);
        return meta;
    };

    const metaIn = async (id: string, dir: FileSystemDirectoryHandle) => readMeta(id, await (await (await dir.getFileHandle('meta.json')).getFile()).text());
    const all = async () => {
        const found: ProjectMeta[] = [];
        for await (const [id, handle] of (projects as unknown as { entries(): AsyncIterable<[string, FileSystemHandle]> }).entries()) {
            if (handle.kind !== 'directory' || !isProjectId(id)) continue;
            try {
                const meta = await metaIn(id, handle as FileSystemDirectoryHandle);
                if (meta) found.push(meta);
            } catch {
                // A folder without its name is not listed.
            }
        }
        return found;
    };

    return {
        list: async () => (await all()).filter((meta) => !meta.thrown).sort(byOpened),
        thrown: async () => (await all()).filter((meta) => meta.thrown).sort((a, b) => b.thrown! - a.thrown!),
        async throwAway(id, away = true) {
            const meta = await metaIn(id, await folder(id));
            if (meta) await putMeta({ ...meta, thrown: away ? Date.now() : undefined });
        },
        async erase(id) {
            await projects.removeEntry(id, { recursive: true });
        },
        async create(name, fill) {
            const id = newProjectId();
            const dir = await folder(id, true);
            try {
                await dir.getFileHandle('log', { create: true });
                await fill?.(id);
                // Its name last: a folder without one is not listed (`list`).
                const now = Date.now();
                return await putMeta({ id, name: cleanName(name), created: now, opened: now });
            } catch (error) {
                // Never listed: what was written of it goes, so no half project is left taking room.
                await projects.removeEntry(id, { recursive: true }).catch(() => undefined);
                throw error;
            }
        },
        touch: (meta) => putMeta({ ...meta, opened: Date.now() }),
        async read(id) {
            const dir = await folder(id);
            const file = await dir.getFileHandle('log', { create: true });
            return (await file.getFile()).text();
        },
        async append(id, text) {
            if (!text) return;
            const dir = await folder(id);
            await write(await dir.getFileHandle('log', { create: true }), text, true);
        },
        async rewrite(id, text) {
            const dir = await folder(id);
            await write(await dir.getFileHandle('log', { create: true }), text, false);
        },
        rename: (meta, name) => putMeta({ ...meta, name: cleanName(name), named: true }),
        readSteps: async (id) => readIfThere(await folder(id), 'steps'),
        async appendSteps(id, text) {
            const dir = await folder(id);
            await write(await dir.getFileHandle('steps', { create: true }), text, true);
        },
        readVersions: async (id) => readIfThere(await folder(id), 'versions.json'),
        async readNote(id, name) {
            return readIfThere(await folder(id), note(name));
        },
        async writeNote(id, name, text) {
            const dir = await folder(id);
            await write(await dir.getFileHandle(note(name), { create: true }), text, false);
        },
        async listBlobs(id) {
            const found = new Map<string, number>();
            const dir = await blobFolder(id, false).catch(() => null);
            if (!dir) return found;
            for await (const [hash, handle] of (dir as unknown as { entries(): AsyncIterable<[string, FileSystemHandle]> }).entries()) {
                if (handle.kind === 'file' && isBlobHash(hash)) found.set(hash, (await (handle as FileSystemFileHandle).getFile()).size);
            }
            return found;
        },
        async readBlob(id, hash) {
            if (!isBlobHash(hash)) return null;
            try {
                const dir = await blobFolder(id, false);
                return new Uint8Array(await (await (await dir.getFileHandle(hash)).getFile()).arrayBuffer());
            } catch {
                return null;
            }
        },
        async writeBlob(id, hash, bytes) {
            if (!isBlobHash(hash)) throw new Error('not a blob’s hash');
            const dir = await blobFolder(id, true);
            // Written beside, then moved under its hash: a tab closed mid-write leaves a part, never a short blob.
            const part = (await dir.getFileHandle(`${hash}.part`, { create: true })) as FileSystemFileHandle & { move?: (to: string) => Promise<void> };
            if (typeof part.move !== 'function') {
                await dir.removeEntry(`${hash}.part`).catch(() => undefined);
                await write(await dir.getFileHandle(hash, { create: true }), bytes, false);
                return;
            }
            await write(part, bytes, false);
            await part.move(hash);
        },
        async tidyBlobs(id) {
            const dir = await blobFolder(id, false).catch(() => null);
            if (!dir) return;
            const parts: string[] = [];
            for await (const [name] of (dir as unknown as { entries(): AsyncIterable<[string, FileSystemHandle]> }).entries()) if (/^[0-9a-f]{64}\.part$/.test(name)) parts.push(name);
            for (const name of parts) await dir.removeEntry(name).catch(() => undefined);
        },
        async deleteBlob(id, hash) {
            if (!isBlobHash(hash)) return;
            const dir = await blobFolder(id, false).catch(() => null);
            await dir?.removeEntry(hash).catch(() => undefined);
        },
    };
}
