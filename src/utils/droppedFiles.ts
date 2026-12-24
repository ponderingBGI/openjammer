/**
 * What a drag let go: its files, and those in the folders among them, each at
 * its path under the folder's number (`0/Song/Song.oj.blobs/<hash>`): two
 * folders of one name stay two.
 */

export interface Dropped {
    path: string;
    file: File;
}

/** Every file under one entry; what cannot be read is left out. */
async function under(entry: FileSystemEntry, at: string): Promise<Dropped[]> {
    // Hidden files are the system's own (`.DS_Store`).
    if (entry.name.startsWith('.')) return [];
    const path = `${at}${entry.name}`;
    if (entry.isFile) {
        const file = await new Promise<File | null>((done) => (entry as FileSystemFileEntry).file(done, () => done(null)));
        return file ? [{ path, file }] : [];
    }
    const reader = (entry as FileSystemDirectoryEntry).createReader();
    const found: Dropped[] = [];
    // A folder is read a part at a time, until a part is empty.
    for (;;) {
        const part = await new Promise<FileSystemEntry[]>((done) => reader.readEntries(done, () => done([])));
        if (!part.length) return found;
        for (const one of part) found.push(...(await under(one, `${path}/`)));
    }
}

/** The sounds a hand holds that are files of the person's folders: which files they are is known once they are let go. */
export interface HeldSound {
    name: string;
    file: () => Promise<File>;
}
const SOUNDS_DRAG_TYPE = 'application/x-openjammer-sounds';
let held: readonly HeldSound[] = [];

/** Take sounds into the hand, as the drag begins. Every place that takes files takes them. */
export function holdSounds(transfer: DataTransfer, sounds: readonly HeldSound[]): void {
    held = sounds;
    transfer.setData(SOUNDS_DRAG_TYPE, String(sounds.length));
}
/** The sounds a drag holds, when it began on the shelf. */
export const heldSounds = (transfer: DataTransfer): readonly HeldSound[] => (transfer.types.includes(SOUNDS_DRAG_TYPE) ? held : []);
/** Whether a drag brings files, from the computer or from the shelf. */
export const carriesFiles = (transfer: DataTransfer): boolean => transfer.types.includes('Files') || transfer.types.includes(SOUNDS_DRAG_TYPE);

/** A folder that a drag let go: its files, and the browser's own hold on it where there is one, to be asked for while the drop is heard. */
export interface DroppedFolder {
    name: string;
    handle: () => Promise<FileSystemDirectoryHandle | null>;
    files: () => Promise<Dropped[]>;
}

/** The folders of a drop. Call it while the drop is heard. */
export const droppedFolders = (transfer: DataTransfer): DroppedFolder[] =>
    Array.from(transfer.items ?? [], (item) => ({ item, entry: item.webkitGetAsEntry?.() ?? null }))
        .filter(({ entry }) => entry?.isDirectory)
        .map(({ item, entry }, n) => ({
            name: entry!.name,
            handle: async () => (item.getAsFileSystemHandle?.() ?? Promise.resolve(null)).then((handle) => handle as FileSystemDirectoryHandle | null, () => null),
            files: () => under(entry!, `${n}/`),
        }));

/** The files of a drop that lie in no folder of it. Call it while the drop is heard. */
export function looseFiles(transfer: DataTransfer): Dropped[] {
    const names = new Set(droppedFolders(transfer).map(({ name }) => name));
    // A folder is among the files too, as one with nothing in it.
    return Array.from(transfer.files).filter((file) => !(names.has(file.name) && !file.type)).map((file) => ({ path: file.name, file }));
}

/** Read a drop. Call it while the drop is heard: the browser empties the transfer after. */
export async function droppedFiles(transfer: DataTransfer): Promise<Dropped[]> {
    const loose = looseFiles(transfer);
    const inside = droppedFolders(transfer).map(({ files }) => files());
    const shelf = heldSounds(transfer).map(({ name, file }) => file().then((read) => [{ path: name, file: read }], () => []));
    return [...loose, ...(await Promise.all([...shelf, ...inside])).flat()];
}
