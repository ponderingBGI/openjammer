/**
 * The lists of songs on the shelf: playlists, set lists, what a person heard
 * elsewhere (`songs/lists.ts`). They name songs and hold none. Kept in
 * IndexedDB, for every project.
 */

import { createStore, delMany, setMany, values } from 'idb-keyval';
import { create } from 'zustand';
import type { SongList } from '../songs/listed';

export interface KeptList extends SongList {
    id: string;
    /** When it was put here or opened last: the shelf shows the latest first. */
    at: number;
}

interface ListState {
    lists: Readonly<Record<string, KeptList>>;
}

export const useListStore = create<ListState>(() => ({ lists: {} }));

const kept = createStore('openjammer-lists', 'kept');
let loaded: Promise<void> | null = null;

/** The lists of earlier visits. Each is kept by itself: another tab may put others there. */
export function loadLists(): Promise<void> {
    loaded ??= values<KeptList>(kept).catch((error: unknown) => {
        console.error('[lists] not read:', error);
        return [];
    }).then((had) => {
        useListStore.setState(({ lists }) => ({ lists: { ...Object.fromEntries(had.map((list) => [list.id, list])), ...lists } }));
        useListStore.subscribe(({ lists }, { lists: was }) => {
            if (lists === was) return;
            const written = Object.values(lists).filter((list) => was[list.id] !== list);
            const gone = Object.keys(was).filter((id) => !lists[id]);
            void Promise.all([setMany(written.map((list) => [list.id, list]), kept), delMany(gone, kept)]).catch((error: unknown) => console.error('[lists] not kept:', error));
        });
    });
    return loaded;
}

/** Put lists on the shelf, the first of them on top. One that is there under its name is written anew. Answers the id of the first. */
export function putLists(lists: readonly SongList[]): string | null {
    const had = Object.values(useListStore.getState().lists);
    const now = Date.now();
    const names = new Set<string>();
    const put = lists.map(({ name: called, songs }, n): KeptList => {
        // Two that came together under one name are two.
        let name = called;
        for (let next = 2; names.has(name); next++) name = `${called} ${next}`;
        names.add(name);
        return { id: had.find((one) => one.name === name)?.id ?? crypto.randomUUID(), name, songs, at: now - n };
    });
    useListStore.setState({ lists: { ...useListStore.getState().lists, ...Object.fromEntries(put.map((list) => [list.id, list])) } });
    return put[0]?.id ?? null;
}

/** A list was opened: it stands before the others from then on. */
export function touchList(id: string): void {
    const { lists } = useListStore.getState();
    if (lists[id]) useListStore.setState({ lists: { ...lists, [id]: { ...lists[id], at: Date.now() } } });
}

export function removeList(id: string): void {
    const { [id]: _, ...lists } = useListStore.getState().lists;
    useListStore.setState({ lists });
}
