/**
 * What a person gets when they ask Google for their own data of YouTube Music
 * (Google Takeout): what they heard, their library and their playlists. Lists
 * of songs come from it, and nothing else: the songs are not in it.
 *
 * What they heard comes as `watch-history.json` or `.html`, its name and its
 * words in the language of the account. A playlist is a table of video ids
 * alone; what these are called is known from the history and the library.
 */

import { columnsOf, readTable, songOfWords, tidy, type ListedSong, type SongList } from './listed';

interface Text { path: string; text: string }

/** Songs heard once say little. */
const LEAST = 2;
/** The songs heard most: so many. */
const MOST = 1000;

const HISTORY = /^\s*\[\s*\{\s*"header"\s*:/;
const PAGE = /class="outer-cell/;
const WATCH = /[?&]v=([\w-]{11})/;

const isTable = ({ path }: Text) => /\.csv$/i.test(path);
/** Whether a file is of such an export: the history, or a table of video ids. */
export const isExport = (path: string, text: string): boolean =>
    HISTORY.test(text) || PAGE.test(text) || (/\.csv$/i.test(path) && columnsOf(readTable(text.slice(0, text.search(/\r?\n|$/)))[0] ?? [])?.id !== undefined);

/** One song heard: its id, what stands for its name, and its channel. */
interface Heard { id: string; words: string; channel: string }

function heardOfJson(text: string): Heard[] {
    let all: unknown;
    try {
        all = JSON.parse(text);
    } catch {
        return [];
    }
    const said = (value: unknown) => (typeof value === 'string' ? value : '');
    const heard = (Array.isArray(all) ? all : []).flatMap((one: { header?: unknown; title?: unknown; titleUrl?: unknown; subtitles?: Array<{ name?: unknown }> }) => {
        const id = WATCH.exec(said(one.titleUrl))?.[1];
        const channel = said(one.subtitles?.[0]?.name);
        return one.header === 'YouTube Music' && id && channel ? [{ id, words: said(one.title), channel }] : [];
    });
    if (heard.every(({ words }) => words.startsWith('Watched '))) return heard.map((one) => ({ ...one, words: one.words.slice('Watched '.length) }));
    // Another language, such as `„Teardrop“ angesehen`: what all of them have around the name is no part of it.
    const [first, ...others] = [...new Set(heard.map(({ words }) => words))];
    if (first === undefined || !others.length) return heard;
    let [before, after] = [first, first];
    for (const words of others) {
        while (!words.startsWith(before)) before = before.slice(0, -1);
        while (!words.endsWith(after)) after = after.slice(1);
    }
    // Names that begin alike keep their letters: only whole words and quotes are around them.
    before = before.replace(/[\p{L}\p{N}]+$/u, '');
    after = after.replace(/^[\p{L}\p{N}]+/u, '');
    return heard.map((one) => ({ ...one, words: one.words.slice(before.length, one.words.length - after.length) }));
}

const SIGNS: Readonly<Record<string, string>> = { amp: '&', lt: '<', gt: '>', quot: '"', nbsp: ' ' };
/** A sign by its number. One that there is not says nothing. */
const signOf = (number: number) => (number <= 0x10ffff ? String.fromCodePoint(number) : '');
const unescaped = (words: string) => words.replace(/&(?:#(\d+)|#x([\da-f]+)|(\w+));/gi, (all, decimal?: string, hex?: string, name?: string) =>
    (decimal ? signOf(Number(decimal)) : hex ? signOf(Number.parseInt(hex, 16)) : SIGNS[name!.toLowerCase()] ?? all));

/** The page has a cell for each, with the service, a link to the song and one to its channel. */
function heardOfPage(text: string): Heard[] {
    const heard: Heard[] = [];
    for (let at = text.search(PAGE); at >= 0;) {
        const next = text.indexOf('class="outer-cell', at + 1);
        const cell = text.slice(at, next < 0 ? undefined : next);
        at = next;
        if (!/title">\s*YouTube Music\s*</.test(cell)) continue;
        const [song, channel] = [...cell.matchAll(/<a href="([^"]*)">([^<]*)<\/a>/g)];
        const id = song && WATCH.exec(unescaped(song[1]!))?.[1];
        if (id && channel) heard.push({ id, words: unescaped(song![2]!), channel: unescaped(channel[2]!) });
    }
    return heard;
}

/** The song of a video: `Massive Attack - Topic` is an artist's own channel, and any other video says the artist in its name, or its channel does. */
function songOf({ words, channel }: Omit<Heard, 'id'>): ListedSong | null {
    // One that is gone is called by its address.
    if (!words.trim() || /^https?:/.test(words)) return null;
    const artist = /^(.+) - Topic$/.exec(channel)?.[1];
    if (artist) return { title: tidy(words), artist: tidy(artist) };
    const song = songOfWords(words);
    return song.artist ? song : { ...song, artist: tidy(channel.replace(/\s*VEVO$/i, '').replace(/([a-z])([A-Z])/g, '$1 $2')) };
}

export function readExport(files: readonly Text[]): { lists: SongList[]; unnamed: number } {
    const heard = files.flatMap(({ text }) => (HISTORY.test(text) ? heardOfJson(text) : PAGE.test(text) ? heardOfPage(text) : []));
    const known = new Map<string, ListedSong>();
    const times = new Map<string, number>();
    for (const one of heard) {
        times.set(one.id, (times.get(one.id) ?? 0) + 1);
        const song = known.has(one.id) ? null : songOf(one);
        if (song) known.set(one.id, song);
    }
    const lists: SongList[] = [];
    const most = [...times].filter(([id, count]) => count >= LEAST && known.has(id)).sort(([, a], [, b]) => b - a).slice(0, MOST);
    if (most.length) lists.push({ name: 'Most played', songs: most.map(([id, count]) => ({ ...known.get(id)!, times: count })) });

    const tables = files.filter(isTable).flatMap(({ path, text }) => {
        const [head = [], ...rows] = readTable(text);
        const columns = columnsOf(head);
        return columns ? [{ name: path.split('/').at(-1)!.replace(/\.csv$/i, ''), columns, rows }] : [];
    });
    // Those that say names come first: the others need them.
    const library: ListedSong[] = [];
    for (const { columns: { id, title, artist }, rows } of tables) {
        if (title === undefined) continue;
        for (const row of rows) {
            if (!row[title]) continue;
            const song = { title: tidy(row[title]), artist: tidy((artist !== undefined && row[artist]) || '') };
            library.push(song);
            if (id !== undefined && row[id]) known.set(row[id], song);
        }
    }
    if (library.length) lists.push({ name: 'Library', songs: library });
    let unnamed = 0;
    for (const { name, columns: { id, title }, rows } of tables) {
        if (title !== undefined || id === undefined) continue;
        const ids = rows.map((row) => row[id]!).filter((one) => /^[\w-]{11}$/.test(one));
        const songs = ids.flatMap((one) => known.get(one) ?? []);
        unnamed += ids.length - songs.length;
        // `Friday-videos.csv`, whatever `videos` is called in that language.
        if (songs.length) lists.push({ name: name.replace(/[ -]\p{L}+$/u, '') || name, songs });
    }
    return { lists, unnamed };
}
