import { beforeEach, describe, expect, it } from 'vitest';
import { useLibraryStore } from '../../store/libraryStore';
import type { CoreSession } from '../CoreSession';
import { parseStoredLine, type StoredBlob } from '../coreLive';
import { attachTakeNames, callSound, constantOf, CORE_LIBRARY_ID, itemIdOf, hashOfItem, libraryRows, syncCoreLibrary, wordsOf } from '../coreLibrary';

const A = 'a'.repeat(64);
const B = 'b'.repeat(64);
const C = 'c'.repeat(64);

describe('the stored lines of the library', () => {
    it('reads a stored line, and refuses one that is not', () => {
        expect(parseStoredLine(`${A} 1200 shared "kick one.wav" s.sample,t.zone1`)).toEqual({
            hash: A, size: 1200, where: 'shared', name: 'kick one.wav', readers: ['s.sample', 't.zone1'],
        });
        expect(parseStoredLine(`${A} 0 missing "" -`)).toMatchObject({ name: '', readers: [] });
        expect(parseStoredLine(`${A} 5 elsewhere "x" -`)).toBeNull();
        expect(parseStoredLine(`ABC 5 here "x" -`)).toBeNull();
        expect(parseStoredLine(`${A} -1 here "x" -`)).toBeNull();
    });
});

describe('the core library in the library store', () => {
    beforeEach(() => {
        useLibraryStore.setState({ items: {} });
    });

    const list: StoredBlob[] = [
        { hash: A, size: 100, where: 'here', name: 'kick.wav', readers: ['s.sample'] },
        { hash: B, size: 0, where: 'missing', name: 'snare.wav', readers: ['t.sample'] },
        { hash: C, size: 50, where: 'here', name: '', readers: [] },
    ];

    it('keeps an item for each blob, and the names, tags and trash a person gave them', () => {
        syncCoreLibrary(list, 7);
        const items = () => useLibraryStore.getState().items;
        expect(items()[itemIdOf(A)]).toMatchObject({ libraryId: CORE_LIBRARY_ID, fileName: 'kick.wav', status: 'available', addedAt: 7 });
        expect(items()[itemIdOf(B)]).toMatchObject({ status: 'missing' });
        expect(items()[itemIdOf(C)]!.fileName).toBe(`Sound ${C.slice(0, 4)}`);
        expect(hashOfItem(itemIdOf(A))).toBe(A);
        expect(hashOfItem('lib-1:kick.wav')).toBeNull();

        callSound(itemIdOf(A), 'Big kick #drums');
        useLibraryStore.getState().trashItem(itemIdOf(C));
        // The patch renames the kick and its bytes arrive for the snare: what the person said stays.
        syncCoreLibrary([{ ...list[0]!, name: 'kick2.wav' }, { ...list[1]!, where: 'here', size: 80 }, list[2]!]);
        expect(items()[itemIdOf(A)]).toMatchObject({ fileName: 'Big kick', relativePath: 'kick2.wav', tags: ['drums'] });
        expect(items()[itemIdOf(B)]).toMatchObject({ status: 'available', fileSize: 80 });
        // An empty name gives back the patch's.
        callSound(itemIdOf(A), '  ');
        expect(items()[itemIdOf(A)]!.fileName).toBe('kick2.wav');
        // A name the patch gives later replaces the hash a row had.
        syncCoreLibrary([{ ...list[2]!, name: 'pad.wav' }]);
        expect(items()[itemIdOf(C)]!.fileName).toBe('pad.wav');
    });

    it('names a take as its recorder does, and a layer as its looper does, though nothing in the patch names it', () => {
        const hear: Record<string, (...said: unknown[]) => void> = {};
        const session = { on: (event: string, listener: (...said: unknown[]) => void) => ((hear[event] = listener), () => {}) } as unknown as CoreSession;
        attachTakeNames(session);
        hear.recorded!('band/rec', `blob:${C}:rec.wav`, 2);
        hear.taken!('loop', 2, `blob:${B}:loop-2.wav`, 2);
        expect(useLibraryStore.getState().items[itemIdOf(B)]!.fileName).toBe('loop-2.wav');
        syncCoreLibrary([list[2]!]);
        expect(useLibraryStore.getState().items[itemIdOf(C)]).toMatchObject({ fileName: 'rec.wav', fileSize: 50, status: 'available' });
    });

    it('reads a name and tags from one field, and writes them back', () => {
        syncCoreLibrary(list);
        const id = itemIdOf(A);
        const item = () => useLibraryStore.getState().items[id]!;
        expect(wordsOf(item())).toBe('kick');
        callSound(id, 'Deep  kick #drums #dark #drums');
        expect(item()).toMatchObject({ fileName: 'Deep kick', tags: ['drums', 'dark'] });
        expect(wordsOf(item())).toBe('Deep kick #drums #dark');
        // A sharp is no tag, and a tag of two words from before stays that.
        useLibraryStore.getState().updateItem(id, { tags: ['old drums'] });
        callSound(id, 'Piano C#4 #old-drums');
        expect(item()).toMatchObject({ fileName: 'Piano C#4', tags: ['old drums'] });
        // Tagging alone leaves the name of the file as it is; `trash` is no tag a person can give.
        syncCoreLibrary(list);
        callSound(itemIdOf(B), 'snare #trash #snares');
        expect(useLibraryStore.getState().items[itemIdOf(B)]).toMatchObject({ fileName: 'snare.wav', tags: ['snares'] });
    });

    it('filters by search and tag, leaves out what was taken off the shelf unless it is played, and puts what is missing first', () => {
        syncCoreLibrary(list);
        callSound(itemIdOf(A), 'kick #drums');
        useLibraryStore.getState().trashItem(itemIdOf(A));
        useLibraryStore.getState().trashItem(itemIdOf(C));
        const items = useLibraryStore.getState().items;
        const names = (query: string, tag: string | null) => libraryRows(list, items, query, tag).map((row) => row.blob.hash);
        expect(names('', null)).toEqual([B, A]);
        expect(names('', 'drums')).toEqual([A]);
        expect(names('DRUM', null)).toEqual([A]);
        expect(names('kick drums', null)).toEqual([A]);
        expect(names('hat', null)).toEqual([]);
    });

    it('sets an input to a row as the blob constant, named for the kinds', () => {
        syncCoreLibrary(list);
        const items = useLibraryStore.getState().items;
        expect(constantOf({ blob: list[0]!, item: items[itemIdOf(A)]! })).toBe(`blob:${A}:kick.wav`);
        // One a person called something goes out under that name, as the WAV it is.
        callSound(itemIdOf(C), 'my pad');
        expect(constantOf({ blob: list[2]!, item: useLibraryStore.getState().items[itemIdOf(C)]! })).toBe(`blob:${C}:my-pad.wav`);
    });
});
