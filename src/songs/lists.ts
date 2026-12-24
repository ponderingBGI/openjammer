/**
 * Lists of songs that other programs and services write down: a playlist, a
 * set list, an export. Only what they say is read, which songs these are and
 * in which order; the songs themselves are the person's own files, found by
 * who made them and what they are called (`sameSong.ts`).
 *
 * Read are M3U, PLS, XSPF, tables (CSV, or with tabs, as most services and DJ
 * programs write them), plain lines of `Artist - Title`, and a person's own
 * export of YouTube Music (`youtubeExport.ts`).
 */

import type { Dropped } from '../utils/droppedFiles';
import { columnsOf, plain, readTable, songOfWords, type Column, type ListedSong, type SongList } from './listed';
import { isExport, readExport } from './youtubeExport';

/** Files that can be nothing else than such a list. */
export const LIST_FILE = /\.(m3u8?|pls|xspf|csv|tsv)$/i;
/** Files let go on the canvas that may be one: a text there is something else. */
export const mayBeList = ({ path }: Pick<Dropped, 'path'>): boolean => LIST_FILE.test(path) || /\.(json|html?)$/i.test(path);
/** Files that may be one. */
const MAY_BE = /\.(m3u8?|pls|xspf|csv|tsv|txt|json|html?)$/i;
/** More than this is no list. */
const MOST = 512 * 1024 ** 2;

const lengthOf = (seconds: number) => (seconds > 0 && Number.isFinite(seconds) ? { seconds: Math.round(seconds) } : {});

/** The name of a file somewhere on a computer, or on the web. */
function fileOfPlace(place: string): { file?: string } {
    let name = place.trim().split(/[\\/]/).at(-1) ?? '';
    if (/^(file|https?):/i.test(place)) {
        try {
            name = decodeURIComponent(name.replace(/[?#].*$/, ''));
        } catch {
            // It has a % of its own.
        }
    }
    return /\.\w{2,5}$/.test(name) ? { file: name } : {};
}
const stem = (file: string) => file.replace(/\.\w{2,5}$/, '').replace(/^\d{1,3}\s*[._-]\s*/, '');

function readM3u(text: string): ListedSong[] {
    const songs: ListedSong[] = [];
    let said: ListedSong | null = null;
    for (const line of text.split(/\r?\n/).map((one) => one.trim())) {
        const [, seconds, words] = /^#EXTINF:\s*(-?[\d.]+)[^,]*,(.*)$/i.exec(line) ?? [];
        if (words !== undefined) said = { ...songOfWords(words), ...lengthOf(Number(seconds)) };
        if (!line || line.startsWith('#')) continue;
        const place = fileOfPlace(line);
        const song = said?.title ? said : place.file ? songOfWords(stem(place.file)) : null;
        if (song) songs.push({ ...song, ...place });
        said = null;
    }
    return songs;
}

function readPls(text: string): ListedSong[] {
    const entries = new Map<number, Record<string, string>>();
    for (const [, key, n, value] of text.matchAll(/^(File|Title|Length)(\d+)=(.*?)\r?$/gim)) {
        entries.set(Number(n), { ...entries.get(Number(n)), [key!.toLowerCase()]: value! });
    }
    return [...entries].sort(([a], [b]) => a - b).flatMap(([, { file = '', title, length }]) => {
        const place = fileOfPlace(file);
        const words = title || (place.file && stem(place.file));
        return words ? [{ ...songOfWords(words), ...lengthOf(Number(length)), ...place }] : [];
    });
}

function readXspf(text: string): SongList[] {
    const xml = new DOMParser().parseFromString(text, 'application/xml');
    const say = (of: Element | Document, name: string) => [...of.getElementsByTagName(name)].find(({ parentNode }) => of.nodeType === 9 || parentNode === of)?.textContent?.trim() ?? '';
    const songs = [...xml.getElementsByTagName('track')].flatMap((track): ListedSong[] => {
        const place = fileOfPlace(say(track, 'location'));
        const [title, artist] = [say(track, 'title'), say(track, 'creator')];
        const words = title || (place.file && stem(place.file));
        return words ? [{ ...(artist ? { title: words, artist } : songOfWords(words)), ...lengthOf(Number(say(track, 'duration')) / 1000), ...place }] : [];
    });
    const root = xml.documentElement;
    return [{ name: root ? say(root, 'title') : '', songs }];
}

/** A length as a table says it: `4:05`, `245`, or `245000` in a column of milliseconds. */
function secondsOf(words: string, head: string): number {
    const parts = words.split(':').map(Number);
    const seconds = parts.reduce((sum, part) => sum * 60 + part, 0);
    return /\bms\b/i.test(plain(head)) || seconds > 36_000 ? seconds / 1000 : seconds;
}

function readRows(rows: string[][]): SongList[] {
    const [head = [], ...songs] = rows;
    const columns = columnsOf(head);
    if (columns?.title === undefined) return [];
    const lists = new Map<string, ListedSong[]>();
    for (const row of songs) {
        const say = (column: Column) => (columns[column] === undefined ? '' : row[columns[column]] ?? '');
        const title = say('title');
        if (!title) continue;
        const times = Number(say('times'));
        const song: ListedSong = {
            ...(say('artist') ? { title, artist: say('artist') } : songOfWords(title)),
            ...lengthOf(secondsOf(say('seconds'), head[columns.seconds ?? -1] ?? '')),
            ...fileOfPlace(say('file')),
            ...(times > 0 ? { times } : {}),
        };
        lists.set(say('list'), [...lists.get(say('list')) ?? [], song]);
    }
    return [...lists].map(([name, all]) => ({ name, songs: all }));
}

/** Lines of a set list: `1. Artist - Title`. None when most of them are no songs. */
export function readLines(text: string): ListedSong[] {
    const lines = text.split(/\r?\n/).map((line) => line.trim().replace(/^(\d{1,3}[.):]|\[?\d{1,2}(:\d\d){1,2}\]?|[-*•])\s+/, '').trim()).filter(Boolean);
    const songs = lines.map(songOfWords).filter(({ artist }) => artist);
    return songs.length * 2 > lines.length ? songs : [];
}

/** The text of a file, however it is written: DJ programs write in UTF-16. */
export async function textOf(file: Blob): Promise<string> {
    const bytes = new Uint8Array(await file.arrayBuffer());
    const wide = bytes[0] === 0xff && bytes[1] === 0xfe ? 'utf-16le' : bytes[0] === 0xfe && bytes[1] === 0xff ? 'utf-16be' : null;
    if (wide) return new TextDecoder(wide).decode(bytes);
    try {
        return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    } catch {
        return new TextDecoder('windows-1252').decode(bytes);
    }
}

function readText(ending: string, text: string): SongList[] {
    if (/^m3u/.test(ending) || text.startsWith('#EXTM3U')) return [{ name: /^#PLAYLIST:(.+)$/im.exec(text)?.[1]?.trim() ?? '', songs: readM3u(text) }];
    if (ending === 'pls') return [{ name: '', songs: readPls(text) }];
    if (ending === 'xspf') return readXspf(text);
    if (ending === 'csv' || ending === 'tsv') return readRows(readTable(text));
    if (ending !== 'txt') return [];
    const table = readRows(readTable(text));
    return table.length ? table : [{ name: '', songs: readLines(text) }];
}

/** The lists among some files, and the files that are none. `unnamed` counts songs of which the lists say no name. */
export async function readLists(files: readonly Dropped[]): Promise<{ lists: SongList[]; rest: Dropped[]; unnamed: number }> {
    const texts: Array<{ from: Dropped; text: string }> = [];
    const rest: Dropped[] = [];
    for (const from of files) {
        if (MAY_BE.test(from.path) && from.file.size <= MOST) texts.push({ from, text: await textOf(from.file) });
        else rest.push(from);
    }
    if (texts.some(({ from, text }) => isExport(from.path, text))) return { ...readExport(texts.map(({ from, text }) => ({ path: from.path, text }))), rest };
    const lists = texts.flatMap(({ from, text }) => {
        const [, name = from.file.name, ending = ''] = /^(.*)\.(\w+)$/.exec(from.file.name) ?? [];
        const found = readText(ending.toLowerCase(), text).filter(({ songs }) => songs.length);
        if (!found.length) rest.push(from);
        return found.map((list) => ({ ...list, name: list.name || name }));
    });
    return { lists, rest, unnamed: 0 };
}
