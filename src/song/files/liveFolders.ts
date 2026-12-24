/**
 * Sets of Ableton Live among what a drag let go. Live saves a set (`.als`) in a
 * folder with its sounds, `<name> Project`, and keeps older ones of it in
 * `Backup`. Such a folder, or a zip of one, is the set and nothing else.
 */

import type { Dropped } from '../../utils/droppedFiles';
import { folderSet, zipSet, type FileSet } from '../../utils/fileSet';

export const isLiveSet = (name: string): boolean => /\.als$/i.test(name);

/** Where the files of a set lie: among `files`, in the folder `home`. */
export interface SetFolder {
    files: FileSet;
    home: string;
}
export type SetFolders = ReadonlyMap<File, SetFolder>;

/** How deep in a folder its set may lie: a zip often has the project's folder in it. Deeper down it is an example among other things. */
const DEEP = 2;

/** The set a folder is there for: the one that lies highest, and of several there the newest. */
function setOf(files: FileSet, root: string): string | undefined {
    const deep = (path: string) => path.slice(root.length).split('/').length - 1;
    return files.paths.filter((path) => isLiveSet(path) && deep(path) <= DEEP && !/(^|\/)Backup\//.test(path))
        .sort((a, b) => deep(a) - deep(b) || files.written(b) - files.written(a))[0];
}

/** Take the sets out of what was let go. `rest` is what has nothing to do with them. */
export async function liveSetsIn(dropped: readonly Dropped[]): Promise<{ sets: File[]; folders: SetFolders; rest: Dropped[] }> {
    const folders = new Map<File, SetFolder>();
    const taken = new Set<Dropped>();
    const take = async (files: FileSet | null, root: string): Promise<boolean> => {
        const path = files && setOf(files, root);
        if (!path) return false;
        const home = path.slice(0, path.lastIndexOf('/') + 1);
        folders.set(new File([await files.read(path) as Uint8Array<ArrayBuffer>], path.slice(home.length)), { files, home });
        return true;
    };
    // Each folder that was let go is named by its number first (`droppedFiles`).
    const roots = new Set(dropped.flatMap(({ path }) => /^\d+\/[^/]+\//.exec(path) ?? []));
    for (const root of roots) {
        const inside = dropped.filter(({ path }) => path.startsWith(root));
        if (await take(folderSet(inside), root)) for (const one of inside) taken.add(one);
    }
    for (const one of dropped) if (!taken.has(one) && /\.zip$/i.test(one.path) && await take(await zipSet(one.file).catch(() => null), '')) taken.add(one);
    return { sets: [...folders.keys()], folders, rest: dropped.filter((one) => !taken.has(one)) };
}
