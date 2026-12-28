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

/** Bounded cache for normalized tag keys (same folder tags repeat thousands of times). */
const KEY_CACHE_MAX = 8_192;
const keyCache = new Map<string, string>();

/** A tag as it is compared: however it is written, and with spaces or without. */
export const keyOf = (tag: string): string => {
    let key = keyCache.get(tag);
    if (key === undefined) {
        if (keyCache.size >= KEY_CACHE_MAX) keyCache.clear();
        key = typed(tag).slice(1).toLowerCase();
        keyCache.set(tag, key);
    }
    return key;
};

/** What the sounds the project keeps are together, once there are others. */
const PROJECT = 'project';

/** Longer than this it is the title of a collection, and no word to sort by. */
const TAG_MAX = 24;

/** The name of a folder as a tag, or null when it says nothing: `01 - Deep House` is `deep house`, `2019` and `WAV` are none. */
export function tagOfFolder(name: string): string | null {
    const tag = name.toLowerCase().replace(/^\d{1,2}\s*[._-]\s*|^0\d\s+/, '').replace(/[\s_]+/g, ' ').trim();
    return tag.length > TAG_MAX || !/\p{L}/u.test(tag) || SOUND_FILE.test(`.${tag}`) ? null : tag;
}

const DIR_TAGS_MAX = 16_384;
const dirTagsCache = new Map<string, readonly string[]>();

const tagsOfPath = (path: string): readonly string[] => {
    const slash = path.lastIndexOf('/');
    if (slash <= 0) return EMPTY_TAGS;
    const dir = path.slice(0, slash);
    let tags = dirTagsCache.get(dir);
    if (tags === undefined) {
        if (dirTagsCache.size >= DIR_TAGS_MAX) dirTagsCache.clear();
        const seen = new Set<string>();
        const list: string[] = [];
        for (const name of dir.split('/')) {
            const tag = tagOfFolder(name);
            if (tag !== null && !seen.has(tag)) {
                seen.add(tag);
                list.push(tag);
            }
        }
        tags = list;
        dirTagsCache.set(dir, tags);
    }
    return tags;
};
const EMPTY_TAGS: readonly string[] = [];

/** The tags of a folder's sound: those of its path, without and with what the person said. */
const soundTags = (path: string, said: Said | undefined): readonly string[] => {
    const own = tagsOfPath(path);
    if (!said || (!said.less?.length && !said.more?.length)) return own;
    const less = said.less;
    const more = said.more;
    const out = less?.length ? own.filter((tag) => !less.includes(tag)) : [...own];
    if (more?.length) {
        const seen = new Set(out);
        for (const tag of more) {
            if (!seen.has(tag)) {
                seen.add(tag);
                out.push(tag);
            }
        }
    }
    return out;
};

/** Known audio file extensions (lowercase, matching `SOUND_FILE` in `coreSamples.ts`) for zero-regex `stemOf`. */
const SOUND_EXTS = new Set(['wav', 'mp3', 'flac', 'ogg', 'oga', 'opus', 'm4a', 'aac', 'aif', 'aiff', 'caf']);

/** What a file is called, without its ending. */
const stemOf = (path: string): string => {
    const slash = path.lastIndexOf('/');
    const start = slash + 1;
    const dot = path.lastIndexOf('.');
    if (dot >= start) {
        const ext = path.slice(dot + 1).toLowerCase();
        if (SOUND_EXTS.has(ext)) return path.slice(start, dot);
    }
    return start === 0 ? path : path.slice(start);
};

/** Shorter than this, in seconds, a file is a sound and no song. */
const SONG_MIN = 60;

/** The `Artist - Title` most songs without a tag are called by; null for a number in front, or for more than two parts. */
function songOfStem({ path, seconds = 0 }: FolderSound): { artist: string; title: string } | null {
    if (seconds < SONG_MIN) return null;
    const [artist = '', title, more] = stemOf(path).split(/\s+[-–]\s+/);
    return !title || more !== undefined || !/\p{L}/u.test(artist) ? null : { artist, title };
}

/** Shared `keys` Set for sounds sharing the exact same directory tags and folder group. */
const sharedKeysCache = new WeakMap<readonly string[], Map<string, ReadonlySet<string>>>();
function keysFor(tags: readonly string[], groups: readonly string[], shareable: boolean): ReadonlySet<string> {
    if (shareable && groups.length === 1) {
        const group = groups[0]!;
        let byGroup = sharedKeysCache.get(tags);
        if (!byGroup) {
            byGroup = new Map();
            sharedKeysCache.set(tags, byGroup);
        }
        let set = byGroup.get(group);
        if (!set) {
            set = new Set<string>([...tags.map(keyOf), keyOf(group)]);
            byGroup.set(group, set);
        }
        return set;
    }
    const set = new Set<string>();
    for (let i = 0; i < tags.length; i++) set.add(keyOf(tags[i]!));
    for (let i = 0; i < groups.length; i++) set.add(keyOf(groups[i]!));
    return set;
}

/** Pre-joined directory metadata shared across all unsaid files in the same `(folder.name, dir)`. */
interface DirMeta {
    tags: readonly string[];
    tagsJoined: string;
    groups: readonly string[];
    keys: ReadonlySet<string>;
}
const DIR_META_MAX = 16_384;
const dirMetaCache = new Map<string, DirMeta>();
const folderGroupsCache = new Map<string, readonly string[]>();

function dirMetaFor(folderName: string, path: string): DirMeta {
    const slash = path.lastIndexOf('/');
    const dir = slash > 0 ? path.slice(0, slash) : '';
    const cacheKey = `${folderName}\0${dir}`;
    let meta = dirMetaCache.get(cacheKey);
    if (meta) return meta;
    if (dirMetaCache.size >= DIR_META_MAX) dirMetaCache.clear();
    const tags = dir ? tagsOfPath(path) : EMPTY_TAGS;
    let groups = folderGroupsCache.get(folderName);
    if (!groups) {
        if (folderGroupsCache.size >= 1024) folderGroupsCache.clear();
        groups = [folderName];
        folderGroupsCache.set(folderName, groups);
    }
    meta = {
        tags,
        tagsJoined: tags.length ? tags.join(' ') : '',
        groups,
        keys: keysFor(tags, groups, true),
    };
    dirMetaCache.set(cacheKey, meta);
    return meta;
}

function rowOf(id: string, name: string, tags: readonly string[], groups: readonly string[], more: Partial<ShelfRow>, where = '', shareKeys = false): ShelfRow {
    const { artist = '', bpm } = more;
    return { ...more, id, name, tags, groups, keys: keysFor(tags, groups, shareKeys), found: `${name} ${artist} ${tags.join(' ')} ${where} ${bpm ? `${Math.round(bpm)}bpm` : ''}`.toLowerCase() };
}

/** A sound of a folder as a row, made once: a folder has many. */
const made = new WeakMap<FolderSound, { folderName: string; said: Said | undefined; row: ShelfRow }>();
function rowOfSound(folder: Folder, sound: FolderSound, said: Said | undefined): ShelfRow {
    const had = made.get(sound);
    if (had && had.said === said && had.folderName === folder.name) return had.row;
    // A song says who made it and what it is, in its tags or in its name. Of any other file its name says more.
    const song = sound.title && sound.artist ? { title: sound.title, artist: sound.artist } : songOfStem(sound);
    const hasTagEdits = Boolean(said && (said.less?.length || said.more?.length));
    let row: ShelfRow;
    if (!hasTagEdits) {
        const meta = dirMetaFor(folder.name, sound.path);
        const name = said?.name ?? song?.title ?? stemOf(sound.path);
        const artist = said?.name ? undefined : song?.artist;
        const bpm = sound.bpm || undefined;
        const foundStr = `${name} ${artist ?? ''} ${meta.tagsJoined} ${sound.path} ${bpm ? `${Math.round(bpm)}bpm` : ''}`.toLowerCase();
        row = {
            id: `${folder.id}/${sound.path}`,
            name,
            artist,
            seconds: sound.seconds,
            bpm,
            key: sound.key || undefined,
            file: { folder: folder.id, sound },
            licence: (sound.from && readLicence(sound.licence)) || undefined,
            tags: meta.tags,
            groups: meta.groups,
            keys: meta.keys,
            found: foundStr,
        };
    } else {
        const tags = soundTags(sound.path, said);
        row = rowOf(soundId(folder.id, sound.path), said?.name ?? song?.title ?? stemOf(sound.path), tags, [folder.name],
            { artist: said?.name ? undefined : song?.artist, seconds: sound.seconds, bpm: sound.bpm || undefined, key: sound.key || undefined, file: { folder: folder.id, sound }, licence: (sound.from && readLicence(sound.licence)) || undefined }, sound.path, false);
    }
    made.set(sound, { folderName: folder.name, said, row });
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

/** Languages whose default UCA collation has no ASCII digraph contractions or ASCII letter reorders. */
const ASCII_SAFE_LANGS = new Set(['en', 'de', 'fr', 'it', 'pt', 'nl', 'ja', 'ko', 'zh']);

/** Whether `collator` uses standard ASCII ordering without locale contractions (e.g. Czech `ch`, Danish `aa`, Welsh `dd`). */
export function canUseAsciiFastCompare(collator: Intl.Collator): boolean {
    const { locale, collation } = collator.resolvedOptions();
    if (collation && collation !== 'default') return false;
    const lang = locale.toLowerCase().split(/[-_]/)[0] ?? '';
    if (!ASCII_SAFE_LANGS.has(lang)) return false;
    return (
        collator.compare('ch', 'd') < 0 &&
        collator.compare('aa', 'b') < 0 &&
        collator.compare('ll', 'm') < 0 &&
        collator.compare('dd', 'e') < 0 &&
        collator.compare('ij', 'j') < 0 &&
        collator.compare('y', 'j') > 0
    );
}

const ASCII_FAST_OK = canUseAsciiFastCompare(names);

/** Exact printable-ASCII base-sensitivity rank table derived once from `names`, avoiding slow UCA calls in hot sorts. */
const ASCII_RANK = (() => {
    const order = Array.from({ length: 128 }, (_, code) => code).sort((a, b) => names.compare(String.fromCharCode(a), String.fromCharCode(b)));
    const table = new Uint8Array(128);
    let rank = 0;
    for (let i = 0; i < order.length; i++) {
        if (i > 0 && names.compare(String.fromCharCode(order[i - 1]!), String.fromCharCode(order[i]!)) !== 0) rank++;
        table[order[i]!] = rank;
    }
    return table;
})();

/** Bucket index for printable ASCII first-char partitioning (all digits share one bucket for numeric sorting). */
const { ASCII_BUCKET, BUCKET_COUNT } = (() => {
    const bucket = new Uint8Array(128);
    const digitRank = ASCII_RANK[48]!;
    let maxBucket = 0;
    for (let c = 32; c < 127; c++) {
        const b = c >= 48 && c <= 57 ? digitRank : ASCII_RANK[c]!;
        bucket[c] = b;
        if (b > maxBucket) maxBucket = b;
    }
    return { ASCII_BUCKET: bucket, BUCKET_COUNT: maxBucket + 1 };
})();

/** Natural case-insensitive comparison matching `names.compare` for printable ASCII, falling back to `names.compare` on non-ASCII, control chars, or locales with ASCII contractions. */
function compareNames(a: string, b: string): number {
    if (!ASCII_FAST_OK) return names.compare(a, b);
    const al = a.length;
    const bl = b.length;
    let ia = 0;
    let ib = 0;
    while (ia < al && ib < bl) {
        const ca = a.charCodeAt(ia);
        const cb = b.charCodeAt(ib);
        if (ca < 32 || ca >= 127 || cb < 32 || cb >= 127) return names.compare(a, b);
        const da = ca >= 48 && ca <= 57;
        const db = cb >= 48 && cb <= 57;
        if (da && db) {
            let za = ia;
            while (za < al && a.charCodeAt(za) === 48) za++;
            let zb = ib;
            while (zb < bl && b.charCodeAt(zb) === 48) zb++;
            let ea = za;
            while (ea < al) {
                const c = a.charCodeAt(ea);
                if (c < 48 || c > 57) break;
                ea++;
            }
            let eb = zb;
            while (eb < bl) {
                const c = b.charCodeAt(eb);
                if (c < 48 || c > 57) break;
                eb++;
            }
            // If either ASCII digit run continues into a non-ASCII/control char (e.g. Unicode fullwidth digit '3０'),
            // defer to Intl.Collator so mixed ASCII/Unicode numeric runs remain transitive.
            if ((ea < al && (a.charCodeAt(ea) < 32 || a.charCodeAt(ea) >= 127)) || (eb < bl && (b.charCodeAt(eb) < 32 || b.charCodeAt(eb) >= 127))) {
                return names.compare(a, b);
            }
            const la = ea - za;
            const lb = eb - zb;
            if (la !== lb) return la - lb;
            for (let k = 0; k < la; k++) {
                const diff = a.charCodeAt(za + k) - b.charCodeAt(zb + k);
                if (diff !== 0) return diff;
            }
            ia = ea;
            ib = eb;
            continue;
        }
        const ra = ASCII_RANK[ca]!;
        const rb = ASCII_RANK[cb]!;
        if (ra !== rb) return ra - rb;
        ia++;
        ib++;
    }
    if (ia === al && ib === bl) return 0;
    // A trailing non-ASCII char (e.g. NFD combining mark like U+0301) can compare base-equal in UCA.
    if (ia === al) {
        const cb = b.charCodeAt(ib);
        return cb < 32 || cb >= 127 ? names.compare(a, b) : -1;
    }
    const ca = a.charCodeAt(ia);
    return ca < 32 || ca >= 127 ? names.compare(a, b) : 1;
}

/** Compare two non-missing rows in canonical shelf order (`compareNames` then `id`). */
const compareRowsByName = (a: ShelfRow, b: ShelfRow): number => compareNames(a.name, b.name) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

/**
 * Bucket-partitioned sort for large shelves: splits by printable-ASCII first-char rank
 * (with all digits in one bucket) so each bucket sorts in L2 cache with ~40% fewer comparisons.
 * Falls back to full sort for contraction locales or if any non-missing row starts with a non-ASCII or control char.
 */
function sortShelfRows(rows: ShelfRow[]): ShelfRow[] {
    const missing = ({ kept: one }: ShelfRow) => (one?.blob.where === 'missing' ? 0 : 1);
    if (!ASCII_FAST_OK || rows.length < 1024) {
        rows.sort((a, b) => missing(a) - missing(b) || compareNames(a.name, b.name) || (a.id < b.id ? -1 : 1));
        return rows;
    }
    const missingRows: ShelfRow[] = [];
    const emptyRows: ShelfRow[] = [];
    const buckets: (ShelfRow[] | undefined)[] = new Array(BUCKET_COUNT);
    let nonAsciiFirst = false;
    for (let i = 0; i < rows.length; i++) {
        const row = rows[i]!;
        if (row.kept?.blob.where === 'missing') {
            missingRows.push(row);
            continue;
        }
        const name = row.name;
        if (name.length === 0) {
            emptyRows.push(row);
            continue;
        }
        const c0 = name.charCodeAt(0);
        if (c0 < 32 || c0 >= 127) {
            nonAsciiFirst = true;
            break;
        }
        const b = ASCII_BUCKET[c0]!;
        let list = buckets[b];
        if (!list) {
            list = [];
            buckets[b] = list;
        }
        list.push(row);
    }
    if (nonAsciiFirst) {
        rows.sort((a, b) => missing(a) - missing(b) || compareNames(a.name, b.name) || (a.id < b.id ? -1 : 1));
        return rows;
    }
    let outIdx = 0;
    if (missingRows.length > 1) missingRows.sort(compareRowsByName);
    for (let i = 0; i < missingRows.length; i++) rows[outIdx++] = missingRows[i]!;
    if (emptyRows.length > 1) emptyRows.sort(compareRowsByName);
    for (let i = 0; i < emptyRows.length; i++) rows[outIdx++] = emptyRows[i]!;
    for (let b = 0; b < BUCKET_COUNT; b++) {
        const list = buckets[b];
        if (!list) continue;
        if (list.length > 1) list.sort(compareRowsByName);
        for (let i = 0; i < list.length; i++) rows[outIdx++] = list[i]!;
    }
    return rows;
}

/** What a row is heard as. */
export const heardAs = ({ id, kept }: ShelfRow): string => kept?.blob.hash ?? id;

/** Last `shelfRows` inputs and sorted output, so repeated warm calls with unchanged inputs avoid re-sorting 100k rows. */
let lastShelf: {
    kept: readonly CoreLibraryRow[];
    folders: readonly Folder[];
    folderSounds: readonly (readonly FolderSound[])[];
    folderSoundLens: readonly number[];
    folderNames: readonly string[];
    said: Readonly<Record<string, Said>>;
    emptySaid: boolean;
    rows: readonly ShelfRow[];
} | null = null;

function isEmptyRecord(record: Readonly<Record<string, unknown>>): boolean {
    for (const _ in record) return false;
    return true;
}

function sameArray<T>(a: readonly T[], b: readonly T[]): boolean {
    if (a === b) return true;
    if (a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
    return true;
}

function sameFolders(prev: NonNullable<typeof lastShelf>, folders: readonly Folder[]): boolean {
    if (prev.folders.length !== folders.length) return false;
    for (let i = 0; i < folders.length; i++) {
        const folder = folders[i]!;
        if (folder !== prev.folders[i] || folder.sounds !== prev.folderSounds[i] || folder.sounds.length !== prev.folderSoundLens[i] || folder.name !== prev.folderNames[i]) {
            return false;
        }
    }
    return true;
}

/** Binary search insertion index for `target` in a sorted slice `[lo, hi)`. */
function lowerBoundRow(rows: readonly ShelfRow[], lo: number, hi: number, target: ShelfRow): number {
    while (lo < hi) {
        const mid = (lo + hi) >>> 1;
        if (compareRowsByName(rows[mid]!, target) < 0) lo = mid + 1;
        else hi = mid;
    }
    return lo;
}

/** Merge two already-sorted `ShelfRow[]` slices into a new sorted array in O(A + B). */
function mergeSortedRows(a: readonly ShelfRow[], b: readonly ShelfRow[]): ShelfRow[] {
    const out = new Array<ShelfRow>(a.length + b.length);
    let ia = 0;
    let ib = 0;
    let k = 0;
    while (ia < a.length && ib < b.length) {
        const ra = a[ia]!;
        const rb = b[ib]!;
        if (compareRowsByName(ra, rb) <= 0) {
            out[k++] = ra;
            ia++;
        } else {
            out[k++] = rb;
            ib++;
        }
    }
    while (ia < a.length) out[k++] = a[ia++]!;
    while (ib < b.length) out[k++] = b[ib++]!;
    return out;
}

/** Per-folder sorted `ShelfRow[]` cache for unsaid sounds, enabling O(N) k-way merge when only one folder changes. */
const folderSortedCache = new WeakMap<readonly FolderSound[], { folderId: string; folderName: string; len: number; rows: readonly ShelfRow[] }>();

function sortedFolderRows(folder: Folder): readonly ShelfRow[] {
    const sounds = folder.sounds;
    const cached = folderSortedCache.get(sounds);
    if (cached && cached.folderId === folder.id && cached.folderName === folder.name && cached.len === sounds.length) {
        return cached.rows;
    }
    const built = new Array<ShelfRow>(sounds.length);
    for (let s = 0; s < sounds.length; s++) built[s] = rowOfSound(folder, sounds[s]!, undefined);
    sortShelfRows(built);
    folderSortedCache.set(sounds, { folderId: folder.id, folderName: folder.name, len: sounds.length, rows: built });
    return built;
}

/** Max changed `said` keys handled via incremental O(K log N) patching before falling back to full rebuild. */
const MAX_INCREMENTAL_SAID = 64;

/** Try to patch `prevRows` incrementally when only `said` changed (1..64 renamed/tagged sounds). */
function tryPatchSaid(
    prevRows: readonly ShelfRow[],
    folders: readonly Folder[],
    prevSaid: Readonly<Record<string, Said>>,
    nextSaid: Readonly<Record<string, Said>>,
    hasMissing: boolean,
): ShelfRow[] | null {
    const changed: string[] = [];
    for (const key in nextSaid) {
        if (prevSaid[key] !== nextSaid[key]) {
            changed.push(key);
            if (changed.length > MAX_INCREMENTAL_SAID) return null;
        }
    }
    for (const key in prevSaid) {
        if (!(key in nextSaid)) {
            changed.push(key);
            if (changed.length > MAX_INCREMENTAL_SAID) return null;
        }
    }
    if (changed.length === 0) return prevRows.slice();

    const changedSet = new Set(changed);
    const folderById = new Map<string, Folder>();
    for (let i = 0; i < folders.length; i++) folderById.set(folders[i]!.id, folders[i]!);

    // Find affected rows (stopping early once all changed ids are found when no missing rows exist).
    const foundIdx = new Map<string, number>();
    let missingEnd = 0;
    for (let i = 0; i < prevRows.length; i++) {
        const row = prevRows[i]!;
        if (hasMissing && row.kept?.blob.where === 'missing') missingEnd = i + 1;
        if (changedSet.has(row.id)) {
            if (row.kept || !row.file) return null;
            foundIdx.set(row.id, i);
            if (!hasMissing && foundIdx.size === changedSet.size) break;
        }
    }
    if (foundIdx.size === 0) return prevRows.slice();

    const rows = prevRows.slice();
    const renamed: ShelfRow[] = [];
    const removeIndices: number[] = [];

    for (const [id, idx] of foundIdx) {
        const oldRow = rows[idx]!;
        const folder = folderById.get(oldRow.file!.folder);
        if (!folder) return null;
        const newRow = rowOfSound(folder, oldRow.file!.sound, nextSaid[id]);
        if (newRow.name === oldRow.name) {
            // Tag-only edit: sort position is unchanged — replace in O(1)!
            rows[idx] = newRow;
        } else {
            removeIndices.push(idx);
            renamed.push(newRow);
        }
    }

    if (renamed.length > 0) {
        removeIndices.sort((a, b) => b - a);
        for (let i = 0; i < removeIndices.length; i++) rows.splice(removeIndices[i]!, 1);
        for (let i = 0; i < renamed.length; i++) {
            const row = renamed[i]!;
            const pos = lowerBoundRow(rows, missingEnd, rows.length, row);
            rows.splice(pos, 0, row);
        }
    }
    return rows;
}

/** Every sound of the project and of the folders, by name. What is missing comes first, since it wants a hand. */
export function shelfRows(kept: readonly CoreLibraryRow[], folders: readonly Folder[], said: Readonly<Record<string, Said>>): ShelfRow[] {
    const emptySaid = isEmptyRecord(said);
    const sameInputsWithoutSaid = lastShelf !== null && sameArray(lastShelf.kept, kept) && sameFolders(lastShelf, folders);
    if (sameInputsWithoutSaid && (lastShelf!.said === said || (lastShelf!.emptySaid && emptySaid))) {
        return lastShelf!.rows.slice();
    }
    // Fast O(K log N) incremental patch when only `said` changed (renaming/tagging 1..64 sounds).
    if (sameInputsWithoutSaid && lastShelf!.said !== said) {
        const hasMissing = kept.length > 0 && lastShelf!.rows[0]?.kept?.blob.where === 'missing';
        const patched = tryPatchSaid(lastShelf!.rows, folders, lastShelf!.said, said, hasMissing);
        if (patched !== null) {
            lastShelf = {
                ...lastShelf!,
                said,
                emptySaid,
                rows: patched.slice(),
            };
            return patched;
        }
    }
    // Fast per-folder sorted cache + k-way merge when `kept` and `said` are empty.
    if (kept.length === 0 && emptySaid && folders.length > 0) {
        let merged: ShelfRow[];
        if (folders.length === 1) {
            merged = sortedFolderRows(folders[0]!).slice();
        } else {
            let acc = sortedFolderRows(folders[0]!);
            for (let f = 1; f < folders.length; f++) {
                acc = mergeSortedRows(acc, sortedFolderRows(folders[f]!));
            }
            merged = acc === sortedFolderRows(folders[0]!) ? acc.slice() : (acc as ShelfRow[]);
        }
        lastShelf = {
            kept: [],
            folders: folders.slice(),
            folderSounds: folders.map((f) => f.sounds),
            folderSoundLens: folders.map((f) => f.sounds.length),
            folderNames: folders.map((f) => f.name),
            said,
            emptySaid,
            rows: merged.slice(),
        };
        return merged;
    }

    const byName = new Map<string, CoreLibraryRow[]>();
    for (let i = 0; i < kept.length; i++) {
        const row = kept[i]!;
        const name = blobName(fileOf(row.blob).replace(SOUND_FILE, '')).toLowerCase();
        const list = byName.get(name);
        if (list) list.push(row);
        else byName.set(name, [row]);
    }
    const both = new Set<CoreLibraryRow>();
    const rows: ShelfRow[] = [];
    const hasKept = byName.size > 0;
    for (let f = 0; f < folders.length; f++) {
        const folder = folders[f]!;
        const sounds = folder.sounds;
        const prefix = `${folder.id}/`;
        for (let s = 0; s < sounds.length; s++) {
            const sound = sounds[s]!;
            const row = rowOfSound(folder, sound, emptySaid ? undefined : said[prefix + sound.path]);
            const one = hasKept ? byName.get(blobName(stemOf(sound.path)).toLowerCase())?.find((other) => !both.has(other) && madeOf(other.blob.size, sound)) : undefined;
            if (!one) {
                rows.push(row);
                continue;
            }
            both.add(one);
            rows.push(rowOf(row.id, row.name, [...new Set([...row.tags, ...tagsOf(one.item)])], [...row.groups, PROJECT], { ...row, kept: one }, sound.path));
        }
    }
    for (let i = 0; i < kept.length; i++) {
        const row = kept[i]!;
        if (both.has(row)) continue;
        rows.push(rowOf(row.item.id, shownName(row.item), tagsOf(row.item), [PROJECT], { kept: row, seconds: row.item.duration || undefined }, fileOf(row.blob)));
    }
    sortShelfRows(rows);
    lastShelf = {
        kept: kept.slice(),
        folders: folders.slice(),
        folderSounds: folders.map((f) => f.sounds),
        folderSoundLens: folders.map((f) => f.sounds.length),
        folderNames: folders.map((f) => f.name),
        said,
        emptySaid,
        rows: rows.slice(),
    };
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

const BPM_RANGE = /^(\d{2,3})-(\d{2,3})$/;

type QueryTerm =
    | { kind: 'key'; key: string }
    | { kind: 'tagPrefix'; prefix: string }
    | { kind: 'bpmOrText'; word: string; low: number; high: number }
    | { kind: 'text'; word: string };

function parseTerm(raw: string): QueryTerm {
    const key = keyAsked(raw);
    if (key) return { kind: 'key', key };
    const word = raw.toLowerCase();
    if (word.startsWith('#')) return { kind: 'tagPrefix', prefix: word.slice(1) };
    const match = BPM_RANGE.exec(word);
    if (match) return { kind: 'bpmOrText', word, low: Number(match[1]), high: Number(match[2]) };
    return { kind: 'text', word };
}

function matchesTerm(row: ShelfRow, term: QueryTerm): boolean {
    switch (term.kind) {
        case 'key':
            return row.key === term.key;
        case 'tagPrefix':
            for (const tag of row.keys) if (tag.startsWith(term.prefix)) return true;
            return false;
        case 'bpmOrText':
            return row.found.includes(term.word) || (row.bpm !== undefined && row.bpm >= term.low && row.bpm <= term.high);
        case 'text':
            return row.found.includes(term.word);
    }
}

/** 128-bit exact character-trigram signature for fast substring rejection with zero false negatives. */
function trigramSignature(text: string): [w0: number, w1: number, w2: number, w3: number] {
    let w0 = 0;
    let w1 = 0;
    let w2 = 0;
    let w3 = 0;
    const len = text.length - 2;
    for (let i = 0; i < len; i++) {
        const h = Math.imul((text.charCodeAt(i) * 131 + text.charCodeAt(i + 1)) * 131 + text.charCodeAt(i + 2), 0x9e3779b1) >>> 25;
        if (h < 64) {
            if (h < 32) w0 |= 1 << h;
            else w1 |= 1 << (h - 32);
        } else if (h < 96) {
            w2 |= 1 << (h - 64);
        } else {
            w3 |= 1 << (h - 96);
        }
    }
    return [w0, w1, w2, w3];
}

interface TrigramSigs {
    s0: Uint32Array;
    s1: Uint32Array;
    s2: Uint32Array;
    s3: Uint32Array;
}

interface ShelfIndex {
    byTag: Map<string, Int32Array> | null;
    byKey: Map<string, Int32Array> | null;
    trigrams: TrigramSigs | null;
    recent: Array<{ tagsKey: string; rawWords: string; words: string; rows: readonly ShelfRow[] }>;
}

const INDEX_MIN = 256;
/** Only build full-table trigrams when scanning >= 32k rows without an existing trigram table (direct scan beats trigram build at <= 10k). */
const TRIGRAM_SCAN_MIN = 32_768;
const RECENT_SEARCH_MAX = 6;
const shelfIndexes = new WeakMap<readonly ShelfRow[], ShelfIndex>();
/** Ephemeral subset arrays returned by `searched()` — never worth indexing because callers narrow and discard them. */
const derivedSubsets = new WeakSet<readonly ShelfRow[]>();

function indexOfRows(rows: readonly ShelfRow[]): ShelfIndex {
    let index = shelfIndexes.get(rows);
    if (!index) {
        index = { byTag: null, byKey: null, trigrams: null, recent: [] };
        shelfIndexes.set(rows, index);
    }
    return index;
}

/**
 * True iff every row matching `next` is mathematically guaranteed to have matched `prev`:
 * either `next` only appends complete new tokens after whitespace, or the extended trailing
 * token keeps the same monotonic kind (`text` -> `text` or `tagPrefix` -> `tagPrefix`).
 */
function isMonotonicSearchPrefix(prev: string, next: string): boolean {
    if (!prev || !next.startsWith(prev)) return false;
    if (/\s$/.test(prev) || next[prev.length] === ' ') return true;
    const space = prev.lastIndexOf(' ');
    const prevTail = space >= 0 ? prev.slice(space + 1) : prev;
    const nextSpace = next.indexOf(' ', space + 1);
    const nextTail = nextSpace >= 0 ? next.slice(space + 1, nextSpace) : next.slice(space + 1);
    const prevParsed = parseTerm(prevTail);
    const nextParsed = parseTerm(nextTail);
    if (prevParsed.kind === 'text' && nextParsed.kind === 'text') return nextParsed.word.startsWith(prevParsed.word);
    if (prevParsed.kind === 'tagPrefix' && nextParsed.kind === 'tagPrefix') return nextParsed.prefix.startsWith(prevParsed.prefix);
    return false;
}

function directSearchRows(rows: readonly ShelfRow[], terms: readonly QueryTerm[], tags: readonly string[]): ShelfRow[] {
    const out: ShelfRow[] = [];
    if (tags.length === 0 && terms.length === 1 && terms[0]!.kind === 'text') {
        const w0 = terms[0]!.word;
        for (let i = 0; i < rows.length; i++) {
            const row = rows[i]!;
            if (row.found.includes(w0)) out.push(row);
        }
    } else if (tags.length === 0 && terms.length === 2 && terms[0]!.kind === 'text' && terms[1]!.kind === 'text') {
        const a = terms[0]!.word.length >= terms[1]!.word.length ? terms[0]!.word : terms[1]!.word;
        const b = a === terms[0]!.word ? terms[1]!.word : terms[0]!.word;
        for (let i = 0; i < rows.length; i++) {
            const row = rows[i]!;
            const f = row.found;
            if (f.includes(a) && f.includes(b)) out.push(row);
        }
    } else {
        outer: for (let i = 0; i < rows.length; i++) {
            const row = rows[i]!;
            for (let t = 0; t < tags.length; t++) if (!row.keys.has(tags[t]!)) continue outer;
            for (let w = 0; w < terms.length; w++) if (!matchesTerm(row, terms[w]!)) continue outer;
            out.push(row);
        }
    }
    return out;
}

function byTagOf(rows: readonly ShelfRow[], index: ShelfIndex): Map<string, Int32Array> {
    if (index.byTag) return index.byTag;
    const tagLists = new Map<string, number[]>();
    const keysToTags = new Map<ReadonlySet<string>, string[]>();
    for (let i = 0; i < rows.length; i++) {
        const keys = rows[i]!.keys;
        let tags = keysToTags.get(keys);
        if (!tags) {
            tags = [...keys];
            keysToTags.set(keys, tags);
        }
        for (let t = 0; t < tags.length; t++) {
            const tag = tags[t]!;
            let list = tagLists.get(tag);
            if (!list) {
                list = [];
                tagLists.set(tag, list);
            }
            list.push(i);
        }
    }
    const byTag = new Map<string, Int32Array>();
    for (const [tag, list] of tagLists) byTag.set(tag, Int32Array.from(list));
    index.byTag = byTag;
    return byTag;
}

function byKeyOf(rows: readonly ShelfRow[], index: ShelfIndex): Map<string, Int32Array> {
    if (index.byKey) return index.byKey;
    const keyLists = new Map<string, number[]>();
    for (let i = 0; i < rows.length; i++) {
        const key = rows[i]!.key;
        if (!key) continue;
        let list = keyLists.get(key);
        if (!list) {
            list = [];
            keyLists.set(key, list);
        }
        list.push(i);
    }
    const byKey = new Map<string, Int32Array>();
    for (const [key, list] of keyLists) byKey.set(key, Int32Array.from(list));
    index.byKey = byKey;
    return byKey;
}

function trigramsOf(rows: readonly ShelfRow[], index: ShelfIndex): TrigramSigs {
    if (index.trigrams) return index.trigrams;
    const n = rows.length;
    const s0 = new Uint32Array(n);
    const s1 = new Uint32Array(n);
    const s2 = new Uint32Array(n);
    const s3 = new Uint32Array(n);
    for (let i = 0; i < n; i++) {
        const text = rows[i]!.found;
        const len = text.length;
        if (len < 3) continue;
        let w0 = 0;
        let w1 = 0;
        let w2 = 0;
        let w3 = 0;
        let c0 = text.charCodeAt(0);
        let c1 = text.charCodeAt(1);
        for (let c = 2; c < len; c++) {
            const c2 = text.charCodeAt(c);
            const h = Math.imul((c0 * 131 + c1) * 131 + c2, 0x9e3779b1) >>> 25;
            if (h < 64) {
                if (h < 32) w0 |= 1 << h;
                else w1 |= 1 << (h - 32);
            } else if (h < 96) {
                w2 |= 1 << (h - 64);
            } else {
                w3 |= 1 << (h - 96);
            }
            c0 = c1;
            c1 = c2;
        }
        s0[i] = w0 >>> 0;
        s1[i] = w1 >>> 0;
        s2[i] = w2 >>> 0;
        s3[i] = w3 >>> 0;
    }
    index.trigrams = { s0, s1, s2, s3 };
    return index.trigrams;
}

/** The words of a search that are looked for on the web, or null when it is about the person's own sounds: their tags, a tempo, a key. */
export function webWords({ words, tags }: Search): string | null {
    const all = words.trim().split(/\s+/);
    return tags.length || words.trim().length < 3 || all.some((word) => word.startsWith('#') || BPM_RANGE.test(word) || keyAsked(word)) ? null : all.join(' ');
}

export function searched(rows: readonly ShelfRow[], { words, tags }: Search): readonly ShelfRow[] {
    const rawWords = words.split(/\s+/).filter(Boolean);
    if (!rawWords.length && !tags.length) return rows;
    const terms = rawWords.map(parseTerm);

    // Small arrays and ephemeral subsets returned by prior `searched()` calls run the tight
    // pre-parsed loop directly without building/caching inverted or trigram indices.
    if (rows.length < INDEX_MIN || derivedSubsets.has(rows)) {
        const out = directSearchRows(rows, terms, tags);
        derivedSubsets.add(out);
        return out;
    }

    const index = indexOfRows(rows);
    const normalizedWords = rawWords.join(' ');
    const tagsKey = tags.length ? tags.join('\0') : '';
    const recordRecent = (out: readonly ShelfRow[]) => {
        const recent = index.recent;
        for (let i = 0; i < recent.length; i++) {
            if (recent[i]!.tagsKey === tagsKey && recent[i]!.words === normalizedWords) {
                recent[i]!.rawWords = words;
                recent[i]!.rows = out;
                return;
            }
        }
        if (recent.length >= RECENT_SEARCH_MAX) recent.shift();
        recent.push({ tagsKey, rawWords: words, words: normalizedWords, rows: out });
    };

    // Incremental monotonic prefix narrowing across consecutive keystrokes in Library / Ctrl+K.
    let bestPrefix: readonly ShelfRow[] | null = null;
    for (let i = index.recent.length - 1; i >= 0; i--) {
        const entry = index.recent[i]!;
        if (entry.tagsKey !== tagsKey) continue;
        if (entry.words === normalizedWords && entry.rawWords !== words) return entry.rows;
        if (entry.words.length < normalizedWords.length && isMonotonicSearchPrefix(entry.words, normalizedWords) && (bestPrefix === null || entry.rows.length < bestPrefix.length)) {
            bestPrefix = entry.rows;
        }
    }
    if (bestPrefix !== null && bestPrefix.length < rows.length) {
        const out = directSearchRows(bestPrefix, terms, tags);
        derivedSubsets.add(out);
        recordRecent(out);
        return out;
    }

    // Pick the smallest exact posting list across pressed tags and musical key filters,
    // building `byTag` / `byKey` only when the query actually uses them.
    let candidates: Int32Array | null = null;
    if (tags.length > 0) {
        const byTag = byTagOf(rows, index);
        for (let t = 0; t < tags.length; t++) {
            const list = byTag.get(tags[t]!);
            if (!list) return [];
            if (candidates === null || list.length < candidates.length) candidates = list;
        }
    }
    for (let w = 0; w < terms.length; w++) {
        const term = terms[w]!;
        if (term.kind === 'key') {
            const list = byKeyOf(rows, index).get(term.key);
            if (!list) return [];
            if (candidates === null || list.length < candidates.length) candidates = list;
        } else if (term.kind === 'tagPrefix') {
            const byTag = byTagOf(rows, index);
            // If exactly one indexed tag starts with this prefix, use its exact posting list.
            let matched: Int32Array | null = null;
            let count = 0;
            for (const [tag, list] of byTag) {
                if (tag.startsWith(term.prefix)) {
                    matched = list;
                    count++;
                    if (count > 1) break;
                }
            }
            if (count === 0) return [];
            if (count === 1 && matched && (candidates === null || matched.length < candidates.length)) candidates = matched;
        }
    }

    // Build combined 128-bit trigram filter mask from all mandatory text terms of length >= 3.
    // Note: JS bitwise `&` yields signed int32; test `(~s & q) !== 0` so MSB bits (31/63/95/127)
    // compare identically to 0 without signed/unsigned mismatch.
    let q0 = 0;
    let q1 = 0;
    let q2 = 0;
    let q3 = 0;
    for (let w = 0; w < terms.length; w++) {
        const term = terms[w]!;
        if (term.kind === 'text' && term.word.length >= 3) {
            const [w0, w1, w2, w3] = trigramSignature(term.word);
            q0 |= w0;
            q1 |= w1;
            q2 |= w2;
            q3 |= w3;
        }
    }
    const hasMask = (q0 | q1 | q2 | q3) !== 0;
    const scanLen = candidates !== null ? candidates.length : rows.length;
    const trigrams = hasMask && (index.trigrams !== null || scanLen >= TRIGRAM_SCAN_MIN) ? trigramsOf(rows, index) : null;
    let out: ShelfRow[];

    if (candidates !== null) {
        out = [];
        if (trigrams) {
            const { s0, s1, s2, s3 } = trigrams;
            outer: for (let c = 0; c < candidates.length; c++) {
                const i = candidates[c]!;
                if (((~s0[i]! & q0) | (~s1[i]! & q1) | (~s2[i]! & q2) | (~s3[i]! & q3)) !== 0) continue;
                const row = rows[i]!;
                for (let t = 0; t < tags.length; t++) if (!row.keys.has(tags[t]!)) continue outer;
                for (let w = 0; w < terms.length; w++) if (!matchesTerm(row, terms[w]!)) continue outer;
                out.push(row);
            }
        } else {
            outer: for (let c = 0; c < candidates.length; c++) {
                const row = rows[candidates[c]!]!;
                for (let t = 0; t < tags.length; t++) if (!row.keys.has(tags[t]!)) continue outer;
                for (let w = 0; w < terms.length; w++) if (!matchesTerm(row, terms[w]!)) continue outer;
                out.push(row);
            }
        }
    } else if (trigrams) {
        out = [];
        const { s0, s1, s2, s3 } = trigrams;
        outer: for (let i = 0; i < rows.length; i++) {
            if (((~s0[i]! & q0) | (~s1[i]! & q1) | (~s2[i]! & q2) | (~s3[i]! & q3)) !== 0) continue;
            const row = rows[i]!;
            for (let w = 0; w < terms.length; w++) if (!matchesTerm(row, terms[w]!)) continue outer;
            out.push(row);
        }
    } else {
        out = directSearchRows(rows, terms, tags);
    }
    derivedSubsets.add(out);
    recordRecent(out);
    return out;
}

/** A tag to press. */
export interface TagChoice {
    key: string;
    name: string;
    pressed: boolean;
}

/** The most tags that stand over the list. The field finds the others. */
const TAGS_MAX = 10;

const tagCountsCache = new WeakMap<readonly ShelfRow[], Map<string, { name: string; count: number }>>();

function displayNameFor(row: ShelfRow, key: string): string {
    for (let i = 0; i < row.groups.length; i++) {
        const name = row.groups[i]!;
        if (keyOf(name) === key) return name;
    }
    for (let i = 0; i < row.tags.length; i++) {
        const name = row.tags[i]!;
        if (keyOf(name) === key) return name;
    }
    return key;
}

function tagCountsOf(shown: readonly ShelfRow[]): Map<string, { name: string; count: number }> {
    let counts = tagCountsCache.get(shown);
    if (counts) return counts;
    // Group rows by shared `keys` Set identity so 100k files in 500 directories iterate 500 Sets instead of 100k.
    const byKeys = new Map<ReadonlySet<string>, { sample: ShelfRow; count: number }>();
    for (let i = 0; i < shown.length; i++) {
        const row = shown[i]!;
        const entry = byKeys.get(row.keys);
        if (entry) entry.count++;
        else byKeys.set(row.keys, { sample: row, count: 1 });
    }
    counts = new Map<string, { name: string; count: number }>();
    for (const [keys, { sample, count }] of byKeys) {
        for (const key of keys) {
            const had = counts.get(key);
            if (had) had.count += count;
            else counts.set(key, { name: displayNameFor(sample, key), count });
        }
    }
    tagCountsCache.set(shown, counts);
    return counts;
}

/**
 * The tags that make the shown list shorter, most used first, after those
 * pressed. One that all of them have would change nothing, and stands there
 * only when it is one of `always`: a folder, which is taken off the shelf there.
 */
export function tagChoices(shown: readonly ShelfRow[], pressed: readonly string[], always: ReadonlySet<string>): TagChoice[] {
    const found = tagCountsOf(shown);
    const pressedSet = new Set(pressed);
    const others: Array<[string, { name: string; count: number }]> = [];
    for (const entry of found) {
        const [key, { count }] = entry;
        if (!pressedSet.has(key) && (count < shown.length || always.has(key))) others.push(entry);
    }
    others.sort(([, a], [, b]) => b.count - a.count || compareNames(a.name, b.name));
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
