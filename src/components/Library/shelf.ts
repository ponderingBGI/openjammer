/**
 * What stands on the shelf: the sounds the project keeps and those of the
 * person's folders, as one list, and the ways to make it shorter.
 *
 * A sound of a folder that the project took in is one row, not two: it stays
 * where it was, and is played and dragged from the project, which has it
 * without the folder too.
 *
 * Under them stand the songs their artists give away that fit the words
 * (`songs/freeSongs.ts`). One that is kept is a sound of a folder.
 *
 * Tags are the person's own words and the names of the folders a file lies in.
 * A search is words and tags. One worth keeping stands among the tags as the
 * words it is made of (`house #vocal 120-126`), and finds what fits it then.
 */

import { blobName } from '../../core/coreLive';
import { callSound, fileOf, readWords, shownName, tagsOf, typed, type CoreLibraryRow } from '../../core/coreLibrary';
import { SOUND_FILE } from '../../core/coreSamples';
import { keyAsked } from '../../core/songKeys';
import type { FreeSong } from '../../songs/freeSongs';
import { readLicence, type Licence } from '../../songs/licence';
import type { ListedSong, SongList } from '../../songs/listed';
import { OwnSongs } from '../../songs/sameSong';
import { soundId, useFolderStore, type Folder, type FolderSound, type Said } from '../../store/folderStore';

/** One row of the shelf: a sound of the project, of a folder, or of both, or a song on the web. */
export interface ShelfRow {
    id: string;
    name: string;
    /** Who made it, when the file says so. */
    artist?: string;
    /** What a person may change on it. */
    tags: readonly string[];
    /** What it belongs to: its folder, the project. */
    groups: readonly string[];
    /** The tags and groups as they are compared. */
    keys: ReadonlySet<string>;
    seconds?: number;
    bpm?: number;
    key?: string;
    /** All it is found by. */
    found: string;
    kept?: CoreLibraryRow;
    file?: { folder: string; sound: FolderSound };
    web?: FreeSong;
    /** A song of a list that is not here. */
    lacks?: ListedSong;
    /** Of a song that was found here. Of the person's own files nothing is asked or said. */
    licence?: Licence;
}

/** A tag as it is compared: however it is written, and with spaces or without. */
export const keyOf = (tag: string): string => typed(tag).slice(1).toLowerCase();

/** What the sounds the project keeps are together, once there are others. */
const PROJECT = 'project';

/** Longer than this it is the title of a collection, and no word to sort by. */
const TAG_MAX = 24;

/** The name of a folder as a tag, or null when it says nothing: `01 - Deep House` is `deep house`, `2019` and `WAV` are none. */
export function tagOfFolder(name: string): string | null {
    const tag = name.toLowerCase().replace(/^\d{1,2}\s*[._-]\s*|^0\d\s+/, '').replace(/[\s_]+/g, ' ').trim();
    return tag.length > TAG_MAX || !/\p{L}/u.test(tag) || SOUND_FILE.test(`.${tag}`) ? null : tag;
}
const tagsOfPath = (path: string) => [...new Set(path.split('/').slice(0, -1).flatMap((name) => tagOfFolder(name) ?? []))];

/** The tags of a folder's sound: those of its path, without and with what the person said. */
const soundTags = (path: string, said: Said | undefined): string[] =>
    [...new Set([...tagsOfPath(path).filter((tag) => !said?.less?.includes(tag)), ...said?.more ?? []])];

/** What a file is called, without its ending. */
const stemOf = (path: string) => path.slice(path.lastIndexOf('/') + 1).replace(SOUND_FILE, '');

/** Shorter than this, in seconds, a file is a sound and no song. */
const SONG_MIN = 60;

/** The `Artist - Title` most songs without a tag are called by; null for a number in front, or for more than two parts. */
function songOfStem({ path, seconds = 0 }: FolderSound): { artist: string; title: string } | null {
    const [artist = '', title, more] = stemOf(path).split(/\s+[-–]\s+/);
    return seconds < SONG_MIN || !title || more !== undefined || !/\p{L}/u.test(artist) ? null : { artist, title };
}

function rowOf(id: string, name: string, tags: readonly string[], groups: readonly string[], more: Partial<ShelfRow>, where = ''): ShelfRow {
    const { artist = '', bpm } = more;
    return { ...more, id, name, tags, groups, keys: new Set([...tags, ...groups].map(keyOf)), found: `${name} ${artist} ${tags.join(' ')} ${where} ${bpm ? `${Math.round(bpm)}bpm` : ''}`.toLowerCase() };
}

/** A sound of a folder as a row, made once: a folder has many. */
const made = new WeakMap<FolderSound, { said: Said | undefined; row: ShelfRow }>();
function rowOfSound(folder: Folder, sound: FolderSound, said: Said | undefined): ShelfRow {
    const had = made.get(sound);
    if (had && had.said === said) return had.row;
    // A song says who made it and what it is, in its tags or in its name. Of any other file its name says more.
    const song = sound.title && sound.artist ? { title: sound.title, artist: sound.artist } : songOfStem(sound);
    const row = rowOf(soundId(folder.id, sound.path), said?.name ?? song?.title ?? stemOf(sound.path), soundTags(sound.path, said), [folder.name],
        { artist: said?.name ? undefined : song?.artist, seconds: sound.seconds, bpm: sound.bpm || undefined, key: sound.key || undefined, file: { folder: folder.id, sound }, licence: (sound.from && readLicence(sound.licence)) || undefined }, sound.path);
    made.set(sound, { said, row });
    return row;
}

/** A song on the web as a row, made once. */
const found = new WeakMap<FreeSong, ShelfRow>();
export function rowOfWeb(song: FreeSong): ShelfRow {
    const had = found.get(song);
    if (had) return had;
    const { from, title, artist, seconds, licence } = song;
    const row = rowOf(from, title, [], [], { artist: artist || undefined, seconds, licence, web: song });
    found.set(song, row);
    return row;
}

/** What the person has, to be asked for the songs of a list. */
export const ownSongs = (all: readonly ShelfRow[]): OwnSongs<ShelfRow> =>
    new OwnSongs(all, ({ file, kept }) => (file ? file.sound.path.split('/').at(-1) : kept && fileOf(kept.blob) || undefined));

/** A song that is not here as a row, made once. */
const lacking = new WeakMap<ListedSong, ShelfRow>();

/** A list as rows, in its order: the sounds that are here, each once, and the songs that are not. */
export function rowsOfList(list: SongList & { id: string }, own: OwnSongs<ShelfRow>): ShelfRow[] {
    const rows = new Map<string, ShelfRow>();
    for (const song of list.songs) {
        const here = own.find(song);
        const id = here?.id ?? `${list.id}/${song.artist}/${song.title}`;
        if (rows.has(id)) continue;
        const row = here ?? lacking.get(song) ?? rowOf(id, song.title, [], [], { artist: song.artist || undefined, seconds: song.seconds, lacks: song });
        if (!here) lacking.set(song, row);
        rows.set(id, row);
    }
    return [...rows.values()];
}

/** The person's own rows, and under them the songs on the web they have not. One that was just kept (`kept`) stays where it was found. */
export function withWeb(own: readonly ShelfRow[], all: readonly ShelfRow[], songs: readonly FreeSong[], kept: ReadonlySet<string>): readonly ShelfRow[] {
    if (!songs.length) return own;
    const has = new Map(all.flatMap((row) => (row.file?.sound.from ? [[row.file.sound.from, row] as const] : [])));
    const stays = new Set(songs.filter(({ from }) => kept.has(from)).map(({ from }) => has.get(from)));
    return [...own.filter((row) => !stays.has(row)), ...songs.flatMap((song) => (kept.has(song.from) ? has.get(song.from) ?? rowOfWeb(song) : has.has(song.from) ? [] : rowOfWeb(song)))];
}

/** The rates sound files have, in frames a second. */
const RATES = [44_100, 48_000, 88_200, 96_000] as const;

/** Whether bytes the project keeps were made of a file: they are its own, or what a page writes of it (`asWav`: 32-bit floats at its own rate). */
const madeOf = (size: number, sound: FolderSound): boolean =>
    size === sound.size || Boolean(sound.seconds) && [1, 2].some((channels) => RATES.some((rate) => Math.abs((size - 44) / (channels * 4 * rate) - sound.seconds!) < 0.15));

const names = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });

/** What a row is heard as. */
export const heardAs = ({ id, kept }: ShelfRow): string => kept?.blob.hash ?? id;

/** Where each row stood when the list was sorted last. Names are slow to compare, and a list that is nearly in order takes few looks. */
let stood: ReadonlyMap<string, number> = new Map();

/** Every sound of the project and of the folders, by name. What is missing comes first, since it wants a hand. */
export function shelfRows(kept: readonly CoreLibraryRow[], folders: readonly Folder[], said: Readonly<Record<string, Said>>): ShelfRow[] {
    const byName = new Map<string, CoreLibraryRow[]>();
    for (const row of kept) {
        const name = blobName(fileOf(row.blob).replace(SOUND_FILE, '')).toLowerCase();
        byName.set(name, [...byName.get(name) ?? [], row]);
    }
    const both = new Set<CoreLibraryRow>();
    const rows: ShelfRow[] = [];
    for (const folder of folders) {
        for (const sound of folder.sounds) {
            const row = rowOfSound(folder, sound, said[soundId(folder.id, sound.path)]);
            const one = byName.size ? byName.get(blobName(stemOf(sound.path)).toLowerCase())?.find((other) => !both.has(other) && madeOf(other.blob.size, sound)) : undefined;
            if (!one) {
                rows.push(row);
                continue;
            }
            both.add(one);
            rows.push(rowOf(row.id, row.name, [...new Set([...row.tags, ...tagsOf(one.item)])], [...row.groups, PROJECT], { ...row, kept: one }, sound.path));
        }
    }
    for (const row of kept) {
        if (both.has(row)) continue;
        rows.push(rowOf(row.item.id, shownName(row.item), tagsOf(row.item), [PROJECT], { kept: row, seconds: row.item.duration || undefined }, fileOf(row.blob)));
    }
    const missing = ({ kept: one }: ShelfRow) => (one?.blob.where === 'missing' ? 0 : 1);
    const place = new Map(rows.map((row) => [row, stood.get(row.id) ?? Infinity]));
    if (stood.size) rows.sort((a, b) => (place.get(a) === place.get(b) ? 0 : place.get(a)! - place.get(b)!));
    rows.sort((a, b) => missing(a) - missing(b) || names.compare(a.name, b.name) || (a.id < b.id ? -1 : 1));
    stood = new Map(rows.map(({ id }, n) => [id, n]));
    return rows;
}

// ---- a shorter list --------------------------------------------------------------------

/** What the list is made shorter by. */
export interface Search {
    words: string;
    /** As {@link keyOf} has them, in the order they were pressed. */
    tags: readonly string[];
}
export const EVERYTHING: Search = { words: '', tags: [] };

/** A search as it is kept, in words. */
export const searchWords = ({ words, tags }: Search): string => [words.trim().replace(/\s+/g, ' '), ...tags.map((tag) => `#${tag}`)].filter(Boolean).join(' ');
/** A kept search again. */
export function searchOf(kept: string): Search {
    const { name, tags } = readWords(kept, []);
    return { words: name, tags };
}

/** Whether a row holds one word: in its name, its tags or its path; `#dr` is the beginning of a tag, `120-126` a tempo between them, `Am` or `8A` a key. */
function holds(row: ShelfRow, word: string): boolean {
    const key = keyAsked(word);
    if (key) return row.key === key;
    word = word.toLowerCase();
    if (word.startsWith('#')) return [...row.keys].some((tag) => tag.startsWith(word.slice(1)));
    const [, low, high] = /^(\d{2,3})-(\d{2,3})$/.exec(word) ?? [];
    return row.found.includes(word) || Boolean(low && row.bpm) && row.bpm! >= Number(low) && row.bpm! <= Number(high);
}

/** The words of a search that are looked for on the web, or null when it is about the person's own sounds: their tags, a tempo, a key. */
export function webWords({ words, tags }: Search): string | null {
    const all = words.trim().split(/\s+/);
    return tags.length || words.trim().length < 3 || all.some((word) => word.startsWith('#') || /^\d{2,3}-\d{2,3}$/.test(word) || keyAsked(word)) ? null : all.join(' ');
}

export function searched(rows: readonly ShelfRow[], { words, tags }: Search): readonly ShelfRow[] {
    const all = words.split(/\s+/).filter(Boolean);
    return all.length || tags.length ? rows.filter((row) => tags.every((tag) => row.keys.has(tag)) && all.every((word) => holds(row, word))) : rows;
}

/** A tag to press. */
export interface TagChoice {
    key: string;
    name: string;
    pressed: boolean;
}

/** The most tags that stand over the list. The field finds the others. */
const TAGS_MAX = 10;

/**
 * The tags that make the shown list shorter, most used first, after those
 * pressed. One that all of them have would change nothing, and stands there
 * only when it is one of `always`: a folder, which is taken off the shelf there.
 */
export function tagChoices(shown: readonly ShelfRow[], pressed: readonly string[], always: ReadonlySet<string>): TagChoice[] {
    const found = new Map<string, { name: string; count: number }>();
    for (const { tags, groups, keys } of shown) {
        for (const key of keys) {
            const had = found.get(key);
            if (had) had.count++;
            else found.set(key, { name: [...groups, ...tags].find((name) => keyOf(name) === key)!, count: 1 });
        }
    }
    const others = [...found].filter(([key, { count }]) => !pressed.includes(key) && (count < shown.length || always.has(key)))
        .sort(([, a], [, b]) => b.count - a.count || names.compare(a.name, b.name));
    return [
        ...pressed.map((key) => ({ key, name: found.get(key)?.name ?? key, pressed: true })),
        ...others.slice(0, Math.max(0, TAGS_MAX - pressed.length)).map(([key, { name }]) => ({ key, name, pressed: false })),
    ];
}

// ---- what a person says ----------------------------------------------------------------

/** What is said of the chosen sounds, as it is typed in one field: the name and tags of one, the tags that several share. */
export function wordsOfRows(rows: readonly ShelfRow[]): string {
    const [first, ...others] = rows;
    if (!first) return '';
    const shared = first.tags.filter((tag) => others.every(({ keys }) => keys.has(keyOf(tag))));
    return [...(others.length ? [] : [first.name]), ...shared.map(typed)].join(' ');
}

/** Say of the chosen sounds what was typed. Of several it is tags alone, and what they do not share stays. */
export function sayOfRows(rows: readonly ShelfRow[], words: string): void {
    const several = rows.length > 1;
    const before = readWords(wordsOfRows(rows), []).tags.map(keyOf);
    const { name, tags } = readWords(several ? words.replace(/(^|\s)(?=[^\s#])/g, '$1#') : words, rows[0]?.tags ?? []);
    const now = new Set(tags.map(keyOf));
    const less = new Set(before.filter((key) => !now.has(key)));
    const more = tags.filter((tag) => !before.includes(keyOf(tag)));
    const said = { ...useFolderStore.getState().said };
    for (const row of rows) {
        const next = [...row.tags.filter((tag) => !less.has(keyOf(tag))), ...more.filter((tag) => !row.keys.has(keyOf(tag)))];
        const called = several ? row.name : name;
        if (row.kept) callSound(row.kept.item.id, [called === row.name ? shownName(row.kept.item) : called, ...next.map(typed)].join(' '));
        if (!row.file) continue;
        const { sound, folder } = row.file;
        const own = tagsOfPath(sound.path);
        const id = soundId(folder, sound.path);
        const was = said[id];
        said[id] = {
            ...(called !== row.name ? (called ? { name: called } : {}) : was?.name ? { name: was.name } : {}),
            more: next.filter((tag) => !own.includes(tag)),
            less: own.filter((tag) => !next.includes(tag)),
        };
    }
    useFolderStore.setState({ said });
}
