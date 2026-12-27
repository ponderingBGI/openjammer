/**
 * A folder of the person's own sounds, however this computer lets a page read
 * one. One interface, three ways:
 *
 * - **a handle** (Chrome, Edge): the folder is kept, and the browser may ask
 *   the person once more in a later visit;
 * - **the app** (`src-tauri/src/folders.rs`): the system's dialog, and the app
 *   reads what lies under the folders that were picked there;
 * - **files** (Firefox, Safari): what the person handed over is there until the
 *   page goes.
 *
 * Nothing is copied: a file is read when it is heard, drawn or used.
 */

import { tauriBridge } from '../core/desktopBridge';
import { SOUND_FILE } from '../core/coreSamples';
import type { DroppedFolder } from '../utils/droppedFiles';
import { verifyPermission } from '../utils/fileSystemAccess';
import type { Bytes, ReadPart } from '../core/soundFiles';

/** A sound file of a folder: where it lies under it, and what tells it from another. */
export interface Listed {
    /** With `/` between its folders, on every system. */
    path: string;
    size: number;
    modified: number;
}

/** A file that can be read, whole or in parts. */
export interface Readable {
    size: number;
    modified: number;
    part: ReadPart;
    whole: () => Promise<File>;
}

/** How a folder is found again. It is kept as it is, in the browser's own storage. */
export type Place = { handle: FileSystemDirectoryHandle } | { app: string } | { files: string };

export interface FolderSource {
    /** Whether it may be read. With `ask` the browser may ask the person: only while a hand presses something. */
    open(ask: boolean): Promise<boolean>;
    /** The sounds in it and in the folders under it, some at a time. One it had is said as it was, where looking costs more than the list. */
    list(had: ReadonlyMap<string, Listed>): AsyncIterable<Listed[]>;
    /** One of its files. Rejects when it is not there. */
    at(path: string): Promise<Readable>;
    /** Have `changed` called whenever something changes in it, with the paths of what did where they are known. Rejects where this cannot be heard; absent where a page cannot. */
    watch?(changed: (paths: readonly string[]) => void): Promise<() => void | Promise<void>>;
    /** What is found in a song by listening to it. Null for one that cannot be read. Absent where the page listens itself. */
    hear?(path: string): Promise<HeardSong | null>;
    /** Put a new file into it, asking the person if need be, and answer what it is called there. Absent where a page cannot. */
    add?(name: string, bytes: Bytes): Promise<string>;
}

/** What is found in a song by listening to it: `bpm` is 0 without a beat, and without a key there is none. */
export interface HeardSong {
    seconds: number;
    bpm: number;
    key: string | null;
    /** Its small picture, 255 at full scale, where who listened drew it. */
    peaks?: readonly number[];
}

/** What a hand picked. */
export interface Picked {
    name: string;
    place: Place;
}

/** Hidden files and what a system leaves beside them are no sounds. */
const isHidden = (name: string) => name.startsWith('.') || name === '__MACOSX';
/** How many files are looked at together. */
const TOGETHER = 64;

const readable = (file: File): Readable => ({
    size: file.size,
    modified: file.lastModified,
    part: async (from, to) => new Uint8Array(await file.slice(from, to).arrayBuffer()),
    whole: async () => file,
});

/** `Take.wav`, `Take 2.wav`, ... until one is free. */
async function freeName(name: string, taken: (name: string) => Promise<boolean>): Promise<string> {
    const [, stem, ending] = /^(.*?)(\.\w+)?$/.exec(name)!;
    let free = name;
    for (let n = 2; await taken(free); n++) free = `${stem} ${n}${ending ?? ''}`;
    return free;
}

function handleSource(root: FileSystemDirectoryHandle): FolderSource {
    const folder = async (steps: readonly string[]) => {
        let at = root;
        for (const step of steps) at = await at.getDirectoryHandle(step);
        return at;
    };
    /** The last file being put into it: a name is free until the one before has its file. */
    let last: Promise<unknown> = Promise.resolve();
    const put = async (name: string, bytes: Bytes) => {
        const free = await freeName(name, (one) => root.getFileHandle(one).then(() => true, () => false));
        const made = await root.getFileHandle(free, { create: true });
        try {
            const file = await made.createWritable();
            try {
                await file.write(bytes);
                await file.close();
            } catch (error) {
                await file.abort().catch(() => undefined);
                throw error;
            }
        } catch (error) {
            // No empty file stays behind.
            await root.removeEntry(free).catch(() => undefined);
            throw error;
        }
        return free;
    };
    return {
        open: (ask) => verifyPermission(root, ask),
        async *list(had) {
            const folders: Array<{ dir: FileSystemDirectoryHandle; path: string }> = [{ dir: root, path: '' }];
            let files: Array<{ path: string; file: FileSystemFileHandle }> = [];
            const looked = async (): Promise<Listed[]> => {
                const some = files;
                files = [];
                const found = await Promise.all(some.map(async ({ path, file }) => had.get(path)
                    // One that may not be read, or went meanwhile, is left out.
                    ?? file.getFile().then(({ size, lastModified }) => ({ path, size, modified: lastModified }), () => null)));
                return found.filter((one) => one !== null);
            };
            for (let next = folders.pop(); next; next = folders.pop()) {
                for await (const entry of next.dir.values()) {
                    if (isHidden(entry.name)) continue;
                    const path = `${next.path}${entry.name}`;
                    if (entry.kind === 'directory') folders.push({ dir: entry as FileSystemDirectoryHandle, path: `${path}/` });
                    else if (SOUND_FILE.test(entry.name)) files.push({ path, file: entry as FileSystemFileHandle });
                    if (files.length >= TOGETHER) yield await looked();
                }
            }
            yield await looked();
        },
        async at(path) {
            const steps = path.split('/');
            const name = steps.pop()!;
            return readable(await (await (await folder(steps)).getFileHandle(name)).getFile());
        },
        async add(name, bytes) {
            if (!(await verifyPermission(root, true, 'readwrite'))) throw new Error('Not allowed');
            const added = last.then(() => put(name, bytes));
            last = added.catch(() => undefined);
            return added;
        },
        ...(window.FileSystemObserver && {
            async watch(changed: (paths: readonly string[]) => void) {
                const observer = new window.FileSystemObserver!((records) => {
                    changed(records.flatMap(({ relativePathComponents: to, relativePathMovedFrom: from }) => [to, from ?? []].map((steps) => steps.join('/')).filter(Boolean)));
                });
                await observer.observe(root, { recursive: true });
                return () => observer.disconnect();
            },
        }),
    };
}

/** How much of a file the app hands over at once. */
const PIECE = 8 * 1024 ** 2;

function appSource(id: string): FolderSource {
    const app = tauriBridge();
    /** The files as the app listed them last. */
    let known = new Map<string, Listed>();
    const list = async () => {
        const found = await app!.invoke<Listed[]>('folder_list', { id });
        known = new Map(found.map((one) => [one.path, one]));
        return found;
    };
    return {
        open: async () => app !== null,
        async *list() {
            yield await list();
        },
        async at(path) {
            if (!known.has(path)) await list();
            const file = known.get(path);
            if (!file) throw new Error('Not there');
            const part: ReadPart = async (from, to) => new Uint8Array(await app!.invoke<ArrayBuffer>('folder_read', { id, path, from, to }));
            return {
                size: file.size,
                modified: file.modified,
                part,
                async whole() {
                    const parts: Bytes[] = [];
                    for (let from = 0; from < file.size; from += PIECE) parts.push(await part(from, Math.min(file.size, from + PIECE)));
                    return new File(parts, path.split('/').at(-1)!, { lastModified: file.modified });
                },
            };
        },
        add(name, bytes) {
            // One line says what it is and where it goes, and the bytes follow as they are.
            const line = new TextEncoder().encode(`${JSON.stringify({ id, name })}\n`);
            const sent = new Uint8Array(line.length + bytes.length);
            sent.set(line);
            sent.set(bytes, line.length);
            return app!.invoke<string>('folder_add', sent);
        },
        async watch(changed) {
            const leave = await app!.listen<string>('folder-changed', (which) => { if (which === id) changed([]); });
            await app!.invoke('folder_watch', { id, on: true }).catch((error: unknown) => {
                leave();
                throw error;
            });
            return async () => {
                leave();
                await app!.invoke('folder_watch', { id, on: false });
            };
        },
        hear: (path) => app!.invoke<HeardSong | null>('folder_hear', { id, path }),
    };
}

/** The files a person handed over in this visit, by the key of their folder. */
const handed = new Map<string, ReadonlyMap<string, File>>();

function filesSource(key: string): FolderSource {
    return {
        open: async () => handed.has(key),
        async *list() {
            yield [...handed.get(key) ?? []].map(([path, { size, lastModified }]) => ({ path, size, modified: lastModified }));
        },
        async at(path) {
            const file = handed.get(key)?.get(path);
            if (!file) throw new Error('Not there');
            return readable(file);
        },
    };
}

/** A folder of files that came each with its path under it. */
function filesFolder(name: string, files: ReadonlyArray<readonly [path: string, file: File]>): Picked {
    const key = crypto.randomUUID();
    handed.set(key, new Map(files.filter(([path]) => SOUND_FILE.test(path) && !path.split('/').some(isHidden))));
    return { name, place: { files: key } };
}

export function sourceOf(place: Place): FolderSource {
    if ('handle' in place) return handleSource(place.handle);
    return 'app' in place ? appSource(place.app) : filesSource(place.files);
}

/** Whether two places are the same folder of the computer. */
export const samePlace = async (a: Place, b: Place): Promise<boolean> =>
    ('handle' in a && 'handle' in b ? a.handle.isSameEntry(b.handle) : 'app' in a && 'app' in b && a.app === b.app);

/** Have the person pick a folder, the way there is one here. Null when they did not. Only while a hand presses something. */
export async function pickFolder(): Promise<Picked | null> {
    const app = tauriBridge();
    if (app) {
        const picked = await app.invoke<{ id: string; name: string } | null>('folder_pick');
        return picked && { name: picked.name, place: { app: picked.id } };
    }
    if (window.showDirectoryPicker) {
        const handle = await window.showDirectoryPicker({ mode: 'read', startIn: 'music' }).catch((error: Error) => {
            if (error.name === 'AbortError') return null;
            throw error;
        });
        return handle && { name: handle.name, place: { handle } };
    }
    const input = document.createElement('input');
    input.type = 'file';
    input.webkitdirectory = true;
    const files = await new Promise<File[]>((done) => {
        input.onchange = () => done([...input.files ?? []]);
        input.oncancel = () => done([]);
        input.click();
    });
    if (!files.length) return null;
    const inside = (file: File) => file.webkitRelativePath.split('/').slice(1).join('/');
    return filesFolder(files[0]!.webkitRelativePath.split('/')[0]!, files.map((file) => [inside(file), file] as const));
}

/** The folder of the songs Openjammer keeps for the person, made when it is not there: in their music on the computer, in a page in the browser's own files. */
export async function songsFolder(): Promise<Picked> {
    const app = tauriBridge();
    if (app) {
        const { id, name } = await app.invoke<{ id: string; name: string }>('folder_songs');
        return { name, place: { app: id } };
    }
    const handle = await navigator.storage.getDirectory().then((root) => root.getDirectoryHandle('Songs', { create: true }));
    // So that the browser does not clear them away when the disk is full. It may say no, or ask.
    void navigator.storage.persist?.().catch(() => false);
    return { name: handle.name, place: { handle } };
}

/** A folder that a drag let go. Call it while the drop is heard. Where the browser hands over none to keep, its files are read now. */
export async function takeFolder({ name, handle, files }: DroppedFolder): Promise<Picked> {
    const kept = tauriBridge() ? null : await handle();
    if (kept) return { name, place: { handle: kept } };
    return filesFolder(name, (await files()).map(({ path, file }) => [path.split('/').slice(2).join('/'), file] as const));
}
