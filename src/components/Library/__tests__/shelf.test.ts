/** What stands on the shelf, and how a long list becomes a short one (`shelf.ts`). */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { itemIdOf, libraryRows, syncCoreLibrary } from '../../../core/coreLibrary';
import type { StoredBlob } from '../../../core/coreLive';
import { useFolderStore, type Folder, type FolderSound } from '../../../store/folderStore';
import { useHistoryStore } from '../../../store/historyStore';
import { useLibraryStore } from '../../../store/libraryStore';
import { recordLibraryEdit } from '../../../store/libraryVerbs';
import { canUseAsciiFastCompare, EVERYTHING, sayOfRows, searched, searchOf, searchWords, shelfRows, tagChoices, tagOfFolder, wordsOfRows } from '../shelf';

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

it('matches naive Collator ordering, substring/BPM/key/tag search, and tagChoices on large indexed libraries', () => {
    const keys = ['Am', 'Cm', 'Dm', 'Em', ''];
    const big: Folder = {
        id: 'big',
        name: 'Vault',
        place: { files: 'none' },
        sounds: [
            sound('Cafe/Cafe.wav'),
            sound('Cafe/Cafe\u0301.wav'),
            sound('Cafe/Café.wav'),
            ...Array.from({ length: 600 }, (_, n) => sound(
                `01 - ${n % 2 === 0 ? 'Deep House' : 'Techno'}/${n % 3 === 0 ? 'Pads' : n % 3 === 1 ? 'Kicks' : 'Leads'}/Track ${(n * 37) % 600}_${115 + (n % 25)}bpm.wav`,
                { bpm: 115 + (n % 25), key: keys[n % keys.length] },
            )),
        ],
    };
    const rowsList = shelfRows([], [big], {});
    // Verify ordering matches Intl.Collator exactly, including NFD/NFC combining marks.
    const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });
    const expectedOrder = [...rowsList].sort((a, b) => collator.compare(a.name, b.name) || (a.id < b.id ? -1 : 1));
    expect(rowsList.map(({ id }) => id)).toEqual(expectedOrder.map(({ id }) => id));

    // Verify indexed searched() matches naive scan across all query forms (short/long text, BPM range, musical key, #prefix, pressed tags).
    const naiveSearch = (list: typeof rowsList, words: string, tags: string[]) => {
        const parts = words.split(/\s+/).filter(Boolean);
        return list.filter((row) => tags.every((tag) => row.keys.has(tag)) && parts.every((raw) => {
            if (raw === 'Am' || raw === 'Cm' || raw === 'Dm' || raw === 'Em') return row.key === raw;
            const word = raw.toLowerCase();
            if (word.startsWith('#')) return [...row.keys].some((t) => t.startsWith(word.slice(1)));
            const [, lo, hi] = /^(\d{2,3})-(\d{2,3})$/.exec(word) ?? [];
            return row.found.includes(word) || (Boolean(lo && row.bpm) && row.bpm! >= Number(lo) && row.bpm! <= Number(hi));
        }));
    };

    for (const [words, tags] of [
        ['track 12', []],
        ['deep pad 120-128 Am', []],
        ['#pa 125-135', ['deep-house']],
        ['#tec', []],
        ['#nonexistent', []],
        ['cafe', []],
        ['track 599', []],
        ['130-135', ['techno']],
    ] as [string, string[]][]) {
        const got = searched(rowsList, { words, tags });
        const expected = naiveSearch(rowsList, words, tags);
        expect(got.map(({ id }) => id)).toEqual(expected.map(({ id }) => id));
    }

    // Verify tagChoices preserves exact counts and ordering on indexed lists.
    const top = tagChoices(rowsList, ['techno'], new Set(['vault']));
    expect(top[0]).toEqual({ key: 'techno', name: 'techno', pressed: true });
    expect(top.some(({ key, name }) => key === 'vault' && name === 'Vault')).toBe(true);

    // Regression: ensure trigrams hashing to all 4 word MSBs (bits 31, 63, 95, 127) match cleanly.
    const msbTrigrams: Record<number, string> = {};
    const trigramBit = (s: string) => Math.imul((s.charCodeAt(0) * 131 + s.charCodeAt(1)) * 131 + s.charCodeAt(2), 0x9e3779b1) >>> 25;
    for (let a = 97; a <= 122 && Object.keys(msbTrigrams).length < 4; a++) {
        for (let b = 97; b <= 122 && Object.keys(msbTrigrams).length < 4; b++) {
            for (let c = 97; c <= 122 && Object.keys(msbTrigrams).length < 4; c++) {
                const tri = String.fromCharCode(a, b, c);
                const bit = trigramBit(tri);
                if ((bit === 31 || bit === 63 || bit === 95 || bit === 127) && !msbTrigrams[bit]) msbTrigrams[bit] = tri;
            }
        }
    }
    expect(Object.keys(msbTrigrams)).toHaveLength(4);
    const msbFolder: Folder = {
        id: 'msb',
        name: 'MsbVault',
        place: { files: 'none' },
        sounds: [
            ...Object.entries(msbTrigrams).map(([bit, tri]) => sound(`Drums/hit_${bit}_${tri}.wav`)),
            ...Array.from({ length: 300 }, (_, n) => sound(`Drums/filler_${n}.wav`)),
        ],
    };
    const msbRows = shelfRows([], [msbFolder], {});
    for (const [bit, tri] of Object.entries(msbTrigrams)) {
        const expected = msbRows.filter((row) => row.found.includes(tri));
        expect(expected.length).toBeGreaterThan(0);
        expect(searched(msbRows, { words: tri, tags: [] }).map(({ id }) => id)).toEqual(expected.map(({ id }) => id));
        expect(searched(msbRows, { words: tri, tags: ['drums'] }).map(({ id }) => id)).toEqual(expected.map(({ id }) => id));
        expect(expected.some(({ name }) => name === `hit_${bit}_${tri}`)).toBe(true);
    }

    // Locale-contraction gate: disable ASCII fast path for locales like Czech (`ch` > `h`), Danish (`aa`), Hungarian, or custom collations.
    expect(canUseAsciiFastCompare(new Intl.Collator('en-US', { numeric: true, sensitivity: 'base' }))).toBe(true);
    expect(canUseAsciiFastCompare(new Intl.Collator('cs-CZ', { numeric: true, sensitivity: 'base' }))).toBe(false);
    expect(canUseAsciiFastCompare(new Intl.Collator('da-DK', { numeric: true, sensitivity: 'base' }))).toBe(false);
    expect(canUseAsciiFastCompare(new Intl.Collator('hu-HU', { numeric: true, sensitivity: 'base' }))).toBe(false);
    expect(canUseAsciiFastCompare(new Intl.Collator('de-DE-u-co-phonebk', { numeric: true, sensitivity: 'base' }))).toBe(false);

    // Mixed ASCII + Unicode fullwidth digits must preserve transitive Intl.Collator ordering.
    const mixedDigits: Folder = {
        id: 'mixd',
        name: 'MixedDigits',
        place: { files: 'none' },
        sounds: [sound('Hit 20.wav'), sound('Hit 3\uFF10.wav'), sound('Hit \uFF125.wav')],
    };
    const mixedRows = shelfRows([], [mixedDigits], {});
    const expectedMixed = [...mixedRows].sort((a, b) => collator.compare(a.name, b.name) || (a.id < b.id ? -1 : 1));
    expect(mixedRows.map(({ name }) => name)).toEqual(expectedMixed.map(({ name }) => name));

    // Derived subsets returned by searched() narrow cleanly (matching full-table search) across multi-word & faceted queries.
    const step1 = searched(rowsList, { words: 'track', tags: [] });
    const step2 = searched(step1, { words: 'track deep', tags: [] });
    const step3 = searched(step2, { words: 'track deep Am', tags: [] });
    expect(step2.map(({ id }) => id)).toEqual(searched(rowsList, { words: 'track deep', tags: [] }).map(({ id }) => id));
    expect(step3.map(({ id }) => id)).toEqual(searched(rowsList, { words: 'track deep Am', tags: [] }).map(({ id }) => id));

    // >1024 rows exercises bucket-partitioned sort; verify exact Intl.Collator equivalence across digits, punctuation, and case.
    const bucketFolder: Folder = {
        id: 'bkt',
        name: 'BucketVault',
        place: { files: 'none' },
        sounds: Array.from({ length: 1_200 }, (_, n) => {
            const prefixes = ['01', '2', '10', 'Hat', 'hat', 'Kick', '_fx', 'Alpha', 'zeta', 'Beta'];
            return sound(`Drums/${prefixes[n % prefixes.length]!} ${(n * 17) % 1200}.wav`);
        }),
    };
    const bucketRows = shelfRows([], [bucketFolder], {});
    const expectedBucket = [...bucketRows].sort((a, b) => collator.compare(a.name, b.name) || (a.id < b.id ? -1 : 1));
    expect(bucketRows.map(({ id }) => id)).toEqual(expectedBucket.map(({ id }) => id));

    // Incremental said patching: tag-only edit keeps position; rename binary-inserts in exact Collator order; undo restores cleanly.
    const targetId = bucketRows[500]!.id;
    const target2Id = bucketRows[900]!.id;
    const tagged = shelfRows([], [bucketFolder], { [targetId]: { more: ['favorite'] } });
    expect(tagged[500]!.id).toBe(targetId);
    expect(tagged[500]!.tags).toContain('favorite');
    const renamed = shelfRows([], [bucketFolder], {
        [targetId]: { name: ' 000_very_first', more: ['favorite'] },
        [target2Id]: { name: 'zzzz_very_last' },
    });
    const expectedRenamed = [...renamed].sort((a, b) => collator.compare(a.name, b.name) || (a.id < b.id ? -1 : 1));
    expect(renamed.map(({ id }) => id)).toEqual(expectedRenamed.map(({ id }) => id));
    expect(renamed[0]!.id).toBe(targetId);
    expect(renamed.at(-1)!.id).toBe(target2Id);
    // Removing said entries reverts to the exact original order.
    const reverted = shelfRows([], [bucketFolder], {});
    expect(reverted.map(({ id }) => id)).toEqual(bucketRows.map(({ id }) => id));

    // Multi-folder k-way merge when one folder changes matches full Collator sort identically.
    const fA: Folder = { id: 'fa', name: 'Alpha', place: { files: 'none' }, sounds: Array.from({ length: 300 }, (_, n) => sound(`A/snd_${n}.wav`)) };
    const fB: Folder = { id: 'fb', name: 'Beta', place: { files: 'none' }, sounds: Array.from({ length: 300 }, (_, n) => sound(`B/beat_${n}.wav`)) };
    const merged1 = shelfRows([], [fA, fB], {});
    const fB2: Folder = { ...fB, sounds: [...fB.sounds, sound('B/00_new_drop.wav')] };
    const merged2 = shelfRows([], [fA, fB2], {});
    const expectedMerged2 = [...merged2].sort((a, b) => collator.compare(a.name, b.name) || (a.id < b.id ? -1 : 1));
    expect(merged2.length).toBe(merged1.length + 1);
    expect(merged2.map(({ id }) => id)).toEqual(expectedMerged2.map(({ id }) => id));

    // Incremental typing in searched() must stay exact across monotonic prefixes and non-monotonic key/BPM transitions.
    const typingFolder: Folder = {
        id: 'typ',
        name: 'Typing',
        place: { files: 'none' },
        sounds: [
            ...Array.from({ length: 300 }, (_, n) => sound(`Synths/Warm Pad ${n}.wav`, { bpm: 120 + (n % 10), key: n % 2 === 0 ? 'Cm' : 'Dm' })),
            sound('Drums/Kick 01.ogg', { bpm: 124, key: 'Am' }),
            sound('Atmosphere/Ambient Drone.wav', { bpm: 90, key: 'Cm' }),
        ],
    };
    const typingRows = shelfRows([], [typingFolder], {});
    // Monotonic typing sequence: "w" -> "wa" -> "war" -> "warm" -> "warm " -> "warm p" -> "warm pad".
    for (const q of ['w', 'wa', 'war', 'warm', 'warm ', 'warm p', 'warm pa', 'warm pad']) {
        const expected = typingRows.filter((r) => q.trim().split(/\s+/).every((w) => r.found.includes(w.toLowerCase())));
        expect(searched(typingRows, { words: q, tags: [] }).map(({ id }) => id)).toEqual(expected.map(({ id }) => id));
    }
    // Non-monotonic transitions: "A" (text) -> "Am" (key matching "Kick 01" which has no 'a') -> "Amb" (text matching "Ambient").
    expect(searched(typingRows, { words: 'A', tags: [] }).some(({ name }) => name === 'Kick 01')).toBe(false);
    expect(searched(typingRows, { words: 'Am', tags: [] }).map(({ name }) => name)).toEqual(['Kick 01']);
    expect(searched(typingRows, { words: 'Amb', tags: [] }).map(({ name }) => name)).toEqual(['Ambient Drone']);
    // Non-monotonic BPM transition: "120-12" (text, 0 matches) -> "120-128" (BPM range, matches > 0).
    expect(searched(typingRows, { words: '120-12', tags: [] })).toEqual([]);
    expect(searched(typingRows, { words: '120-128', tags: [] }).length).toBeGreaterThan(200);
});
