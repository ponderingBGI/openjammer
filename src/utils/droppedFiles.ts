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

/** Read a drop. Call it while the drop is heard: the browser empties the transfer after. */
export function droppedFiles(transfer: DataTransfer): Promise<Dropped[]> {
    const folders = Array.from(transfer.items ?? [], (item) => item.webkitGetAsEntry?.() ?? null).filter((entry) => entry?.isDirectory);
    const names = new Set(folders.map((folder) => folder!.name));
    // A folder is among the files too, as one with nothing in it.
    const loose = Array.from(transfer.files).filter((file) => !(names.has(file.name) && !file.type)).map((file) => ({ path: file.name, file }));
    return Promise.all(folders.map((folder, n) => under(folder!, `${n}/`))).then((inside) => [...loose, ...inside.flat()]);
}
