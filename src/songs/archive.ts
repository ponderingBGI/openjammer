/**
 * The Internet Archive, and in it only its netlabels: labels that give their
 * own releases away under Creative Commons. What anybody uploads there may
 * carry a licence nobody had the right to give, so the rest is left out, and
 * so is what is longer than a song: sets and podcasts are made of other
 * people's songs.
 *
 * It finds releases, not songs: the songs of each are read from the list of
 * its files. Both answers may be read by any page.
 */

import { BLOB_MAX } from '../core/coreLive';
import { readLicence, type Licence } from './licence';
import type { FreeSong, SongSource } from './freeSongs';

const SITE = 'https://archive.org';

/** How many releases one search brings, and how many of them are looked into ahead. */
const RELEASES = 60;
const AHEAD = 6;
/** Shorter or longer than this, in seconds, it is no song to play in a set. */
const SONG = { least: 30, most: 20 * 60 };

interface Release {
    identifier: string;
    licenseurl?: string | string[];
}
interface ArchiveFile {
    name: string;
    format: string;
    /** The file this one was made from, when the archive made it. */
    original?: string;
    title?: string;
    artist?: string;
    creator?: string;
    length?: string;
    size?: string;
}
interface Item {
    metadata?: { title?: string; creator?: string | string[] };
    files?: ArchiveFile[];
}

const one = <T>(value: T | T[] | undefined): T | undefined => (Array.isArray(value) ? value[0] : value);

/** How good a file is, by what the archive calls it; the best first. */
const GRADES = [
    { format: /^24bit Flac$/, grade: '24-bit', ending: '.flac' },
    { format: /^Flac$/, grade: 'Lossless', ending: '.flac' },
    { format: /^WAVE$/, grade: 'Lossless', ending: '.wav' },
    { format: /MP3$/, grade: 'MP3', ending: '.mp3' },
] as const;
const gradeOf = ({ format, name }: ArchiveFile) => GRADES.findIndex((one) => one.format.test(format) && name.toLowerCase().endsWith(one.ending));

/** `301.8`, `5:01` or `1:02:03`, in seconds. */
const secondsOf = (length = ''): number => length.split(':').reduce((sum, part) => sum * 60 + (Number(part) || 0), 0);

/** What a file is called when nobody gave it a title: `03_-_night-bus.mp3` is `night-bus`. */
const plain = (name: string) => name.slice(name.lastIndexOf('/') + 1).replace(/\.\w+$/, '').replace(/_+/g, ' ').replace(/^\s*\d{1,3}\s*[-.)]*\s+/, '').trim();

/** The songs among the files of a release, each once, in the best form there is of it. */
export function songsOf(id: string, licence: Licence, { metadata = {}, files = [] }: Item): FreeSong[] {
    // The same song in several forms has one name, whatever its ending.
    const forms = new Map<string, ArchiveFile[]>();
    for (const file of files) {
        if (gradeOf(file) < 0) continue;
        const key = (file.original ?? file.name).replace(/\.\w+$/, '').toLowerCase();
        forms.set(key, [...forms.get(key) ?? [], file]);
    }
    const address = (file: ArchiveFile) => `${SITE}/download/${id}/${file.name.split('/').map(encodeURIComponent).join('/')}`;
    return [...forms.values()].flatMap((same): FreeSong[] => {
        const fits = same.filter(({ size }) => Number(size) > 0 && Number(size) <= BLOB_MAX).sort((a, b) => gradeOf(a) - gradeOf(b) || Number(b.size) - Number(a.size));
        const best = fits[0];
        if (!best) return [];
        const seconds = Math.max(...same.map(({ length }) => secondsOf(length)));
        if (seconds < SONG.least || seconds > SONG.most) return [];
        const said = (field: 'title' | 'artist' | 'creator') => same.find((file) => file[field])?.[field];
        const { grade, ending } = GRADES[gradeOf(best)]!;
        return [{
            from: `${SITE}/details/${id}/${best.name.split('/').map(encodeURIComponent).join('/')}`,
            title: said('title') ?? plain(best.name),
            artist: said('artist') ?? said('creator') ?? one(metadata.creator) ?? '',
            seconds,
            licence,
            hear: address(fits.find((file) => GRADES[gradeOf(file)]!.grade === 'MP3') ?? best),
            file: address(best),
            ending,
            size: Number(best.size),
            grade,
        }];
    });
}

/** Of a release that holds what was searched for in a song's own name, only those songs; of any other, all. */
export function thoseMeant(songs: readonly FreeSong[], words: string): FreeSong[] {
    const all = words.toLowerCase().split(/\s+/).filter(Boolean);
    const holds = (text: string) => all.every((word) => text.toLowerCase().includes(word));
    const titled = songs.filter(({ title }) => holds(title));
    const meant = [...titled, ...songs.filter((song) => !titled.includes(song) && holds(`${song.title} ${song.artist}`))];
    return meant.length ? meant : [...songs];
}

async function ask<T>(address: string, signal?: AbortSignal): Promise<T> {
    const answer = await fetch(address, { signal, credentials: 'omit', referrerPolicy: 'no-referrer' });
    if (!answer.ok) throw new Error(`The Internet Archive answered ${answer.status}`);
    return answer.json() as Promise<T>;
}

/** The words of a search as the archive takes them: all of them, the last one as far as it is typed. */
export function queryOf(words: string, paid: boolean): string {
    // Only letters and digits: everything else means something there.
    const all = words.match(/[\p{L}\p{N}]+/gu) ?? [];
    const said = all.map((word, n) => (n === all.length - 1 && word.length > 2 ? `(${word.toLowerCase()} OR ${word.toLowerCase()}*)` : word.toLowerCase()));
    return ['collection:netlabels', 'mediatype:audio', 'licenseurl:*creativecommons*', `${paid ? 'NOT ' : ''}licenseurl:*nc*`, ...said].join(' AND ');
}

async function releases(words: string, paid: boolean, signal: AbortSignal): Promise<Release[]> {
    const params = new URLSearchParams([['q', queryOf(words, paid)], ['fl[]', 'identifier'], ['fl[]', 'licenseurl'], ['rows', String(RELEASES)], ['output', 'json']]);
    const { response } = await ask<{ response?: { docs?: Release[] } }>(`${SITE}/advancedsearch.php?${params}`, signal);
    return response?.docs ?? [];
}

/** What a release holds does not change while a page is open. It is read to its end: the next word typed often brings the same ones. */
const known = new Map<string, Promise<Item>>();
function itemOf(id: string): Promise<Item> {
    const had = known.get(id);
    if (had) return had;
    const item = ask<Item>(`${SITE}/metadata/${encodeURIComponent(id)}`);
    known.set(id, item);
    item.catch(() => known.delete(id));
    return item;
}

/** The songs of a release that fit. One that cannot be read keeps no other from being shown. */
async function songsIn({ identifier, licenseurl }: Release, words: string): Promise<FreeSong[]> {
    const licence = readLicence(one(licenseurl));
    return licence ? itemOf(identifier).then((item) => thoseMeant(songsOf(identifier, licence, item), words), () => []) : [];
}

export const archive: SongSource = {
    name: 'Internet Archive',
    async *find(words, signal) {
        // Those that may be played anywhere come first.
        const lists = [releases(words, true, signal), releases(words, false, signal)];
        for (const list of lists) list.catch(() => undefined);
        for (const list of lists) {
            const left = await list;
            const ahead: Array<Promise<FreeSong[]>> = [];
            while (left.length || ahead.length) {
                while (left.length && ahead.length < AHEAD) ahead.push(songsIn(left.shift()!, words));
                const songs = await ahead.shift()!;
                signal.throwIfAborted();
                if (songs.length) yield songs;
            }
        }
    },
};
