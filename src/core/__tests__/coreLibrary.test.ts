import { beforeEach, describe, expect, it } from 'vitest';
import { useLibraryStore } from '../../store/libraryStore';
import { parseStoredLine, type StoredBlob } from '../coreLive';
import { constantOf, CORE_LIBRARY_ID, itemIdOf, hashOfItem, libraryRows, renameCoreItem, syncCoreLibrary } from '../coreLibrary';
import { entryLabel, isMiniLab, mapWith, MINILAB3_MAP, nameMatches, readMap, shownOutputs } from '../coreControllers';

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
        useLibraryStore.setState({ items: {}, pinnedTags: [], allTags: [] });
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
        expect(items()[itemIdOf(C)]!.fileName).toBe(`blob ${C.slice(0, 12)}…`);
        expect(hashOfItem(itemIdOf(A))).toBe(A);
        expect(hashOfItem('lib-1:kick.wav')).toBeNull();

        renameCoreItem(itemIdOf(A), 'Big kick');
        useLibraryStore.getState().addTagToItem(itemIdOf(A), 'drums');
        useLibraryStore.getState().trashItem(itemIdOf(C));
        // The patch renames the kick and its bytes arrive for the snare: what the person said stays.
        syncCoreLibrary([{ ...list[0]!, name: 'kick2.wav' }, { ...list[1]!, where: 'here', size: 80 }, list[2]!]);
        expect(items()[itemIdOf(A)]).toMatchObject({ fileName: 'Big kick', relativePath: 'kick2.wav', tags: ['drums'] });
        expect(items()[itemIdOf(B)]).toMatchObject({ status: 'available', fileSize: 80 });
        // An empty name gives back the patch's.
        renameCoreItem(itemIdOf(A), '  ');
        expect(items()[itemIdOf(A)]!.fileName).toBe('kick2.wav');
        // A name the patch gives later replaces the hash a row had.
        syncCoreLibrary([{ ...list[2]!, name: 'pad.wav' }]);
        expect(items()[itemIdOf(C)]!.fileName).toBe('pad.wav');
    });

    it('filters by search and tag, shows the trash only in the trash, and puts what is missing first', () => {
        syncCoreLibrary(list);
        useLibraryStore.getState().addTagToItem(itemIdOf(A), 'drums');
        useLibraryStore.getState().trashItem(itemIdOf(C));
        const items = useLibraryStore.getState().items;
        const names = (query: string, tag: string | null) => libraryRows(list, items, query, tag).map((row) => row.blob.hash);
        expect(names('', null)).toEqual([B, A]);
        expect(names('', 'trash')).toEqual([C]);
        expect(names('', 'drums')).toEqual([A]);
        expect(names('DRUM', null)).toEqual([A]);
        expect(names('kick drums', null)).toEqual([A]);
        expect(names('hat', null)).toEqual([]);
    });

    it('sets an input to a row as the blob constant, named for the kinds', () => {
        syncCoreLibrary(list);
        const items = useLibraryStore.getState().items;
        expect(constantOf({ blob: list[0]!, item: items[itemIdOf(A)]! })).toBe(`blob:${A}:kick.wav`);
        // A row the patch names not keeps the name the page gave it.
        useLibraryStore.getState().updateItem(itemIdOf(C), { fileName: 'my pad.wav' });
        expect(constantOf({ blob: list[2]!, item: useLibraryStore.getState().items[itemIdOf(C)]! })).toMatch(new RegExp(`^blob:${C}:`));
    });
});

describe('a midi.in map', () => {
    it('reads as the engine does: the last entry for an output counts, the rest is left out', () => {
        expect([...readMap('k1=74, p1=n36;f4=17 k1=75 x=3 k2=200 k3= k4=n')]).toEqual([['k1', '75'], ['p1', 'n36'], ['f4', '17']]);
        // Split at the first `=` as the engine does: an entry with a second one is left out.
        expect([...readMap('k1=74=bad k2=71')]).toEqual([['k2', '71']]);
        expect(mapWith('p1=n36 k1=74', 'k3', '21')).toBe('k1=74 k3=21 p1=n36');
        expect(mapWith('k1=74 k3=21', 'k1', null)).toBe('k3=21');
        expect(readMap(MINILAB3_MAP).size).toBe(20);
        expect(entryLabel('74')).toBe('CC 74');
        expect(entryLabel('n36')).toBe('note 36');
    });

    it('shows the outputs a map gives or a wire reads', () => {
        const outs = ['notes', 'control', 'k1', 'k2', 'f1', 'p8'].map((name) => ({ name }));
        expect(shownOutputs('midi.in', outs, 'k2=1', (o) => o === 'p8').map((p) => p.name)).toEqual(['notes', 'control', 'k2', 'p8']);
        expect(shownOutputs('keys.in', outs, '', () => false)).toHaveLength(6);
    });

    it('knows a MiniLab, and a device by a part of its name', () => {
        expect(isMiniLab('Minilab3 Minilab3 MIDI')).toBe(true);
        expect(isMiniLab('Arturia MiniLab 3')).toBe(true);
        expect(isMiniLab('Launchkey Mini')).toBe(false);
        expect(nameMatches('minilab', 'Minilab3 MIDI')).toBe(true);
        expect(nameMatches('', 'Minilab3 MIDI')).toBe(false);
        expect(nameMatches('Keystation', 'Minilab3 MIDI')).toBe(false);
    });
});
