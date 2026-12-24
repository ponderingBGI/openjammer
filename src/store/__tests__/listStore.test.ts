import { expect, it, vi } from 'vitest';

const kept = vi.hoisted(() => new Map<string, unknown>());
vi.mock('idb-keyval', () => ({
    createStore: () => ({}),
    values: async () => [...kept.values()],
    setMany: async (all: Array<[string, unknown]>) => all.forEach(([key, value]) => kept.set(key, value)),
    delMany: async (all: string[]) => all.forEach((key) => kept.delete(key)),
}));

import { loadLists, putLists, removeList, touchList, useListStore, type KeptList } from '../listStore';

const names = () => [...kept.values()].map((list) => (list as KeptList).name).sort();
const written = (all: string[]) => vi.waitFor(() => expect(names()).toEqual(all));

it('keeps each list by itself, beside those of another tab, and two that came with one name', async () => {
    await loadLists();
    const songs = [{ title: 'Nacht', artist: 'Lea' }];
    const first = putLists([{ name: 'mix', songs }, { name: 'mix', songs: [] }]);
    await written(['mix', 'mix 2']);

    // Another tab puts one there, and this one only opens its own.
    kept.set('other', { id: 'other', name: 'theirs', songs, at: 1 });
    touchList(first!);
    await written(['mix', 'mix 2', 'theirs']);

    // The same ones again are the same lists.
    expect(putLists([{ name: 'mix', songs }, { name: 'mix', songs }])).toBe(first);
    expect(Object.keys(useListStore.getState().lists)).toHaveLength(2);
    removeList(first!);
    await written(['mix 2', 'theirs']);
});
