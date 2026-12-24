/** Lists of songs among files a hand let go: they go onto the shelf, which shows the first of them. */

import { toast } from 'sonner';
import { useCoreLibraryPanel } from '../core/coreLibraryPanel';
import { recordLibraryEdit } from '../store/libraryVerbs';
import { loadLists, putLists, useListStore } from '../store/listStore';
import type { Dropped } from '../utils/droppedFiles';
import type { SongList } from './listed';
import { readLines, readLists } from './lists';

async function put(lists: readonly SongList[]): Promise<void> {
    await loadLists();
    let first: string | null = null;
    recordLibraryEdit(lists.length === 1 ? 'Add list' : 'Add lists', () => { first = putLists(lists); });
    useCoreLibraryPanel.getState().showList(first);
}

/** Take the lists, and answer the files that are none. */
export async function takeLists(files: readonly Dropped[]): Promise<Dropped[]> {
    const { lists, rest, unnamed } = await readLists(files);
    if (lists.length) await put(lists);
    if (unnamed) toast.warning(`${unnamed} song${unnamed === 1 ? '' : 's'} left out`, { description: 'The export gives them no name.' });
    return rest;
}

/** Take a set list that was copied as text. False when it is none. */
export function takeWords(text: string): boolean {
    const songs = readLines(text);
    if (songs.length < 2) return false;
    void loadLists().then(() => {
        const names = new Set(Object.values(useListStore.getState().lists).map(({ name }) => name));
        let name = 'Set list';
        for (let n = 2; names.has(name); n++) name = `Set list ${n}`;
        return put([{ name, songs }]);
    });
    return true;
}
