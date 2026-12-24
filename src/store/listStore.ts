/**
 * The lists of songs on the shelf: playlists, set lists, what a person heard
 * elsewhere (`songs/lists.ts`). They name songs and hold none. Kept in
 * IndexedDB, for every project.
 */

import { createStore, get, set } from 'idb-keyval';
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

/** The lists of earlier visits. Until they are here, nothing is written over them. */
export function loadLists(): Promise<void> {
    loaded ??= get<ListState['lists']>('lists', kept).catch((error: unknown) => {
        console.error('[lists] not read:', error);
        return undefined;
    }).then((had) => {
        useListStore.setState(({ lists }) => ({ lists: { ...had, ...lists } }));
        useListStore.subscribe(({ lists }, was) => {
            if (lists !== was.lists) void set('lists', lists, kept).catch((error: unknown) => console.error('[lists] not kept:', error));
        });
    });
    return loaded;
}

/** Put lists on the shelf, the first of them on top. One that is there under its name is written anew. Answers the id of the first. */
export function putLists(lists: readonly SongList[]): string | null {
    const next = { ...useListStore.getState().lists };
    const now = Date.now();
    const ids = lists.map(({ name, songs }, n) => {
        const id = Object.values(next).find((had) => had.name === name)?.id ?? crypto.randomUUID();
        next[id] = { id, name, songs, at: now - n };
        return id;
    });
    useListStore.setState({ lists: next });
    return ids[0] ?? null;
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
