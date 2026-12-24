/** What stands on the shelf, and how a long list becomes a short one (`shelf.ts`). */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { itemIdOf, libraryRows, syncCoreLibrary } from '../../../core/coreLibrary';
import type { StoredBlob } from '../../../core/coreLive';
import { useFolderStore, type Folder, type FolderSound } from '../../../store/folderStore';
import { useHistoryStore } from '../../../store/historyStore';
import { useLibraryStore } from '../../../store/libraryStore';
import { recordLibraryEdit } from '../../../store/libraryVerbs';
import { EVERYTHING, sayOfRows, searched, searchOf, searchWords, shelfRows, tagChoices, tagOfFolder, wordsOfRows } from '../shelf';

vi.mock('idb-keyval', () => ({ createStore: () => ({}), get: async () => undefined, set: async () => undefined, getMany: async () => [], keys: async () => [], delMany: async () => undefined }));

const sound = (path: string, more: Partial<FolderSound> = {}): FolderSound => ({ path, size: path.length * 1000, modified: 1, seconds: 1, read: 2, ...more });
const SAMPLES: Folder = { id: 's', name: 'Samples', place: { files: 'none' }, sounds: [
    sound('Drums/808/Kick deep.wav', { size: 4000 }),
    sound('Drums/808/Snare.wav'),
    sound('Drums/Hats/Hat 10.wav'),
    sound('Drums/Hats/Hat 2.wav'),
    sound('FX/Riser.wav'),
] };
const SONGS: Folder = { id: 'm', name: 'Songs', place: { files: 'none' }, sounds: [
    sound('House/03 track.flac', { title: 'Nacht', artist: 'Lea', bpm: 124, key: 'Am', seconds: 300 }),
    sound('House/Untitled.mp3', { bpm: 118.4, key: '', seconds: 200 }),
] };
const HASH = 'a'.repeat(64);
const blob = (name: string, size: number): StoredBlob => ({ hash: HASH, size, where: 'here', name, readers: [] });

function rows(...blobs: StoredBlob[]) {
    syncCoreLibrary(blobs);
    return shelfRows(libraryRows(blobs, useLibraryStore.getState().items, ''), [SAMPLES, SONGS], useFolderStore.getState().said);
}
const named = (list: ReturnType<typeof rows>, name: string) => list.find((row) => row.name === name)!;

beforeEach(() => {
    useLibraryStore.setState({ items: {}, searches: [] });
    useFolderStore.setState({ folders: {}, said: {} });
    useHistoryStore.getState().clear();
});

it('makes tags of the folders that say something', () => {
    expect(['Drums', '01 - Deep House', '02 Kicks', 'one_shots', '808 kicks', '2019', '808', 'WAV', 'Vengeance Essential House Vol. 3'].map(tagOfFolder))
        .toEqual(['drums', 'deep house', 'kicks', 'one shots', '808 kicks', null, null, null, null]);
});

describe('one list', () => {
    it('has the folders and the project by name, a song by its title', () => {
        expect(rows(blob('Loop.wav', 10)).map(({ name }) => name)).toEqual(['Hat 2', 'Hat 10', 'Kick deep', 'Loop', 'Nacht', 'Riser', 'Snare', 'Untitled']);
        expect(named(rows(), 'Nacht')).toMatchObject({ artist: 'Lea', tags: ['house'], groups: ['Songs'] });
    });

    it('shows what the project took of a folder once, where it was', () => {
        const [, , kick, ...others] = rows(blob('Kick-deep.wav', 4000));
        expect(kick).toMatchObject({ id: 's/Drums/808/Kick deep.wav', groups: ['Samples', 'project'], kept: { blob: { hash: HASH } } });
        expect(others).toHaveLength(4);
        // A song was made a WAV of 32-bit floats at 48 kHz.
        expect(rows(blob('03-track.wav', 44 + 300 * 48_000 * 8)).filter(({ kept }) => kept)).toMatchObject([{ name: 'Nacht' }]);
        // Another sound of that name is another sound.
        expect(rows(blob('Kick-deep.wav', 5000))).toHaveLength(8);
    });
});

describe('a shorter list', () => {
    const names = (words: string, ...tags: string[]) => searched(rows(), { words, tags }).map(({ name }) => name);

    it('reads who made a song in its name, where no tag says it', () => {
        const folder: Folder = { ...SONGS, sounds: [
            sound('1000 Handz - Cascada.mp3', { seconds: 161 }), sound('03 - Nacht.mp3', { seconds: 200 }), sound('A - B - C.mp3', { seconds: 200 }), sound('Kick - Deep.wav', { seconds: 0.5 }),
        ] };
        expect(shelfRows([], [folder], {}).map(({ name, artist }) => [name, artist])).toEqual([['03 - Nacht', undefined], ['A - B - C', undefined], ['Cascada', '1000 Handz'], ['Kick - Deep', undefined]]);
    });

    it('finds by name, artist, path, tag tempo and key', () => {
        expect(names('hat')).toEqual(['Hat 2', 'Hat 10']);
        expect(names('lea')).toEqual(['Nacht']);
        expect(names('808 deep')).toEqual(['Kick deep']);
        expect(names('#dru sn')).toEqual(['Snare']);
        expect(names('120-126')).toEqual(['Nacht']);
        expect(names('118bpm')).toEqual(['Untitled']);
        expect([names('Am'), names('8A'), names('Bb'), names('am')]).toEqual([['Nacht'], ['Nacht'], [], []]);
        expect(names('', 'drums', 'hats')).toEqual(['Hat 2', 'Hat 10']);
        expect(names('')).toHaveLength(7);
    });

    it('offers the tags that fit what is shown, most used first, and those that change nothing only for a folder', () => {
        const all = rows();
        const offered = (list: typeof all, pressed: string[] = [], always: string[] = []) => tagChoices(list, pressed, new Set(always)).map(({ name, pressed: on }) => (on ? `[${name}]` : name));
        expect(offered(all)).toEqual(['Samples', 'drums', 'hats', 'house', 'Songs', 'fx']);
        const drums = searched(all, { words: '', tags: ['drums'] }) as typeof all;
        expect(offered(drums, ['drums'])).toEqual(['[drums]', 'hats']);
        expect(offered(drums, ['drums'], ['samples'])).toEqual(['[drums]', 'Samples', 'hats']);
    });

    it('is kept as its words, and is the same again', () => {
        const search = { words: 'deep 120-126', tags: ['house', 'deep-house'] };
        expect(searchWords(search)).toBe('deep 120-126 #house #deep-house');
        expect(searchOf(searchWords(search))).toEqual(search);
        expect(searchWords(EVERYTHING)).toBe('');
        const { toggleSearch } = useLibraryStore.getState();
        toggleSearch('a');
        toggleSearch('b');
        toggleSearch('a');
        expect(useLibraryStore.getState().searches).toEqual(['b']);
    });
});

describe('what a person says', () => {
    it('renames and tags one, takes a folder\'s tag from it, and undoes it', () => {
        expect(wordsOfRows([named(rows(), 'Kick deep')])).toBe('Kick deep #drums');
        recordLibraryEdit('Rename sound', () => sayOfRows([named(rows(), 'Kick deep')], 'Boom #dark'));
        expect(named(rows(), 'Boom')).toMatchObject({ tags: ['dark'], groups: ['Samples'] });
        // Its own name again, when none is said.
        sayOfRows([named(rows(), 'Boom')], '#dark');
        expect(named(rows(), 'Kick deep').tags).toEqual(['dark']);
        useHistoryStore.getState().undo();
        expect(named(rows(), 'Kick deep').tags).toEqual(['drums']);
        expect(useFolderStore.getState().said).toEqual({});
    });

    it('tags several at once and leaves what they do not share', () => {
        const some = () => ['Hat 2', 'Kick deep', 'Riser'].map((name) => named(rows(), name));
        expect(wordsOfRows(some())).toBe('');
        sayOfRows(some(), 'bright #Set');
        expect(some().map(({ tags }) => tags)).toEqual([['drums', 'hats', 'bright', 'Set'], ['drums', 'bright', 'Set'], ['fx', 'bright', 'Set']]);
        expect(wordsOfRows(some())).toBe('#bright #Set');
        sayOfRows(some(), '#Set');
        expect(some().map(({ tags }) => tags)).toEqual([['drums', 'hats', 'Set'], ['drums', 'Set'], ['fx', 'Set']]);
        expect(some().map(({ name }) => name)).toEqual(['Hat 2', 'Kick deep', 'Riser']);
    });

    it('says it of the project\'s sound too, which has it without the folder', () => {
        const kept = [blob('Kick-deep.wav', 4000)];
        sayOfRows([named(rows(...kept), 'Kick deep')], 'Kick deep #drums #dark');
        expect(useLibraryStore.getState().items[itemIdOf(HASH)]).toMatchObject({ fileName: 'Kick-deep.wav', tags: ['drums', 'dark'] });
        expect(named(rows(...kept), 'Kick deep').tags).toEqual(['drums', 'dark']);
    });
});

it('is quick with twenty thousand files', () => {
    const many: Folder = { ...SAMPLES, sounds: Array.from({ length: 20_000 }, (_, n) => sound(`Pack ${n % 40}/Set ${n % 7}/Sound ${(n * 7919) % 20_000}.wav`)) };
    const since = performance.now();
    const all = shelfRows([], [many], {});
    const found = searched(all, { words: 'sound 19', tags: [] });
    tagChoices(found, [], new Set());
    expect(found.length).toBeGreaterThan(100);
    expect(performance.now() - since).toBeLessThan(2000);
});
