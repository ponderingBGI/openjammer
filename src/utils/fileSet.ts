/**
 * Files that lie together, in a folder or in a zip, each read when it is
 * wanted: a project of another program may hold gigabytes of sound, of which
 * the song plays a part.
 */

import type { Dropped } from './droppedFiles';

export interface FileSet {
    paths: readonly string[];
    /** When a file was last written, in milliseconds. */
    written(path: string): number;
    read(path: string): Promise<Uint8Array>;
}

/** The largest file read out of a zip. */
const LARGEST = 1024 ** 3;
/** The end of a zip: its own 22 bytes, and a remark of up to 64 KiB. */
const END = 22 + 0xffff;
/** Hidden files, and the shadows a system adds. */
const hidden = (path: string): boolean => path.split('/').some((step) => step.startsWith('.') || step === '__MACOSX');

export function folderSet(files: readonly Dropped[]): FileSet {
    const all = new Map(files.filter(({ path }) => !hidden(path)).map(({ path, file }) => [path, file]));
    return {
        paths: [...all.keys()],
        written: (path) => all.get(path)?.lastModified ?? 0,
        read: async (path) => new Uint8Array(await all.get(path)!.arrayBuffer()),
    };
}

const viewOf = async (zip: Blob, from: number, to: number): Promise<DataView> => new DataView(await zip.slice(Math.max(0, from), to).arrayBuffer());

/** The files of a zip, or null when it is none. Only its list is read now. */
export async function zipSet(zip: Blob): Promise<FileSet | null> {
    const { inflate, strFromU8 } = await import('fflate');
    const tail = await viewOf(zip, zip.size - END, zip.size);
    let end = tail.byteLength - 22;
    while (end >= 0 && tail.getUint32(end, true) !== 0x06054b50) end--;
    if (end < 0) return null;
    const [count, size, start] = [tail.getUint16(end + 10, true), tail.getUint32(end + 12, true), tail.getUint32(end + 16, true)];
    // Past four gigabytes the numbers stand elsewhere.
    if (start === 0xffffffff || start + size > zip.size) return null;
    const list = await viewOf(zip, start, start + size);
    const all = new Map<string, { at: number; packed: number; size: number; how: number; written: number }>();
    for (let n = 0, at = 0; n < count && at + 46 <= list.byteLength && list.getUint32(at, true) === 0x02014b50; n++) {
        const [name, extra, remark] = [list.getUint16(at + 28, true), list.getUint16(at + 30, true), list.getUint16(at + 32, true)];
        const path = strFromU8(new Uint8Array(list.buffer, at + 46, name), !(list.getUint16(at + 8, true) & 0x800)).replaceAll('\\', '/');
        const [time, day] = [list.getUint16(at + 12, true), list.getUint16(at + 14, true)];
        if (!path.endsWith('/') && !hidden(path)) {
            all.set(path, {
                at: list.getUint32(at + 42, true), packed: list.getUint32(at + 20, true), size: list.getUint32(at + 24, true), how: list.getUint16(at + 10, true),
                written: new Date(1980 + (day >> 9), ((day >> 5) & 15) - 1, day & 31, time >> 11, (time >> 5) & 63, (time & 31) * 2).getTime(),
            });
        }
        at += 46 + name + extra + remark;
    }
    return {
        paths: [...all.keys()],
        written: (path) => all.get(path)?.written ?? 0,
        read: async (path) => {
            const one = all.get(path)!;
            if (one.size > LARGEST) throw new Error('it is larger than a gigabyte');
            const head = await viewOf(zip, one.at, one.at + 30);
            const from = one.at + 30 + head.getUint16(26, true) + head.getUint16(28, true);
            const packed = new Uint8Array(await zip.slice(from, from + one.packed).arrayBuffer());
            if (!one.how) return packed;
            if (one.how !== 8) throw new Error('it is packed in a way that is not read here');
            return new Promise((done, failed) => { inflate(packed, { size: one.size }, (error, bytes) => (error ? failed(error) : done(bytes))); });
        },
    };
}
