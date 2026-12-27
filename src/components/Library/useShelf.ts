/** Every sound there is, for whoever shows some of them: the library, and the search. */

import { useEffect, useState } from 'react';
import { keptInfo } from '../../core/audition';
import type { CoreGraphBinding } from '../../core/coreGraph';
import { fileOf, libraryRows, syncCoreLibrary } from '../../core/coreLibrary';
import type { StoredBlob } from '../../core/coreLive';
import { useCoreLive } from '../../core/coreLiveStore';
import { SOUND_FILE } from '../../core/coreSamples';
import type { CoreSession } from '../../core/CoreSession';
import { foldersOn, loadFolders, useFolderStore } from '../../store/folderStore';
import { useLibraryStore } from '../../store/libraryStore';
import { shelfRows, type ShelfRow } from './shelf';

/** The sounds the project keeps, as the engine lists them now; null when it does not say. */
export async function storedSounds(session: CoreSession): Promise<readonly StoredBlob[] | null> {
    const blobs = await session.blobs();
    if (!blobs) return null;
    syncCoreLibrary(blobs);
    const sounds: StoredBlob[] = [];
    for (const blob of blobs) {
        const file = fileOf(blob);
        // A project keeps pictures and more beside its sounds. What has no name is looked into.
        if (file ? SOUND_FILE.test(file) : await keptInfo(session, blob.hash)) sounds.push(blob);
    }
    return sounds;
}

/** The sounds of the project, read again whenever the patch, its song or what is beside them changes. Null until they are read. */
export function useSounds(session: CoreSession | undefined): readonly StoredBlob[] | null {
    const [list, setList] = useState<readonly StoredBlob[] | null>(null);
    const missing = useCoreLive((state) => state.missing);
    useEffect(() => {
        if (!session) return;
        let alive = true;
        const read = async () => {
            const sounds = await storedSounds(session);
            if (sounds && alive) setList(sounds);
        };
        let timer = setTimeout(() => void read(), 0);
        const soon = () => {
            clearTimeout(timer);
            timer = setTimeout(() => void read(), 150);
        };
        const offs = (['op', 'kept', 'missing', 'reloaded', 'recorded', 'song', 'songReloaded'] as const).map((news) => session.on(news, soon));
        return () => {
            alive = false;
            clearTimeout(timer);
            for (const off of offs) off();
        };
    }, [session, missing]);
    return list;
}

type LibraryItems = ReturnType<typeof useLibraryStore.getState>['items'];
type Folders = ReturnType<typeof useFolderStore.getState>['folders'];

/** So long after it is asked for the list is made, or made again: many songs are looked into one after the other. In milliseconds. */
const SOON_MS = 120;

/** Made once for what they are made of: a hundred thousand of them take a moment, and are asked for with every opening of the search. */
let made: { of: readonly unknown[]; rows: ShelfRow[] } | null = null;
function rowsOf(list: readonly StoredBlob[] | null, items: LibraryItems, folders: Folders, said: Parameters<typeof shelfRows>[2]): readonly ShelfRow[] {
    const of = [list, items, folders, said];
    if (!made || made.of.some((one, n) => one !== of[n])) made = { of, rows: shelfRows(libraryRows(list ?? [], items, ''), foldersOn({ folders }), said) };
    return made.rows;
}

/** The sounds of the project and of the person's folders, as the library has them. */
export function useShelf(binding: CoreGraphBinding | null | undefined): readonly ShelfRow[] {
    const list = useSounds(binding?.session);
    const items = useLibraryStore((state) => state.items);
    const folders = useFolderStore((state) => state.folders);
    const said = useFolderStore((state) => state.said);
    useEffect(() => void loadFolders(), []);
    const [rows, setRows] = useState<readonly ShelfRow[]>(() => made?.rows ?? []);
    // After what asks for them is there: it is not to wait for a long list.
    useEffect(() => {
        const soon = setTimeout(() => setRows(rowsOf(list, items, folders, said)), SOON_MS);
        return () => clearTimeout(soon);
    }, [list, items, folders, said]);
    return rows;
}
