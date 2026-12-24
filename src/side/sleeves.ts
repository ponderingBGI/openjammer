/**
 * What is on a record: its songs, how they are called and how long they are,
 * from MusicBrainz, whose people write that down for everybody (its facts are
 * free of rights, CC0, and need no key). Only the words typed into the search
 * go there, and only once they are typed.
 *
 * It answers one question a second, and none while many ask: then it is asked
 * again a little later.
 */

import { tidy } from '../songs/listed';

/** A record as the search finds it. */
export interface Sleeve {
    id: string;
    title: string;
    artist: string;
    /** `1998`, or empty. */
    year: string;
    /** `Vinyl`, `CD`, or empty. */
    format: string;
    songs: number;
}
export interface SleeveSong {
    title: string;
    artist: string;
    /** 0 where nobody wrote it down. */
    seconds: number;
}
/** One side of a record, or all of a disc that has none. */
export interface SleeveSide {
    /** `A`, or `Disc 1`. */
    name: string;
    songs: readonly SleeveSong[];
}

const HOME = 'https://musicbrainz.org/ws/2/release';
/** Between two questions, in milliseconds. */
const APART = 1100;
const TRIES = 6;
const SHOWN = 6;

let next = 0;
async function ask(path: string, signal: AbortSignal): Promise<unknown> {
    for (let tried = 1; ; tried++) {
        const wait = next - Date.now();
        next = Math.max(Date.now(), next) + APART;
        if (wait > 0) await new Promise((done) => setTimeout(done, wait));
        signal.throwIfAborted();
        const answer = await fetch(`${HOME}${path}`, { credentials: 'omit', referrerPolicy: 'no-referrer', signal }).catch((error: unknown) => {
            if (signal.aborted || !navigator.onLine) throw error;
            return null;
        });
        if (answer?.ok) return answer.json();
        if (answer && answer.status !== 503 && answer.status !== 429) throw new Error(`Not answered (${answer.status})`);
        if (tried === TRIES) throw new Error('Busy');
        next = Math.max(next, Date.now() + APART * tried);
    }
}

interface Credit { name?: string; joinphrase?: string }
interface Medium { format?: string | null; position?: number; 'track-count'?: number; tracks?: Array<{ number?: string; title?: string; length?: number | null; 'artist-credit'?: Credit[] }> }
interface Release { id: string; title?: string; date?: string; media?: Medium[]; 'track-count'?: number; 'artist-credit'?: Credit[] }

const namesOf = (credit: readonly Credit[] = []) => tidy(credit.map(({ name = '', joinphrase = '' }) => name + joinphrase).join(''));
const isVinyl = ({ media = [] }: Release) => media.some(({ format }) => /vinyl|shellac/i.test(format ?? ''));

/** Records by some words, those on vinyl first, each kind of a record once. */
export async function findSleeves(words: string, signal: AbortSignal): Promise<Sleeve[]> {
    const { releases = [] } = await ask(`?${new URLSearchParams({ query: words, dismax: 'true', fmt: 'json', limit: '60' })}`, signal) as { releases?: Release[] };
    const sleeves = new Map<string, Sleeve>();
    for (const release of [...releases.filter(isVinyl), ...releases.filter((one) => !isVinyl(one))]) {
        const { id, title = '', date = '', media = [] } = release;
        const sleeve: Sleeve = {
            id,
            title: tidy(title),
            artist: namesOf(release['artist-credit']),
            year: date.slice(0, 4),
            format: isVinyl(release) ? 'Vinyl' : media[0]?.format ?? '',
            songs: release['track-count'] ?? media.reduce((sum, one) => sum + (one['track-count'] ?? 0), 0),
        };
        // The same record came out in many countries.
        const same = [sleeve.title, sleeve.artist, sleeve.format, sleeve.songs].join('/').toLowerCase();
        if (sleeve.songs && !sleeves.has(same)) sleeves.set(same, sleeve);
    }
    const vinyl = [...sleeves.values()].filter(({ format }) => format === 'Vinyl');
    const others = [...sleeves.values()].filter(({ format }) => format !== 'Vinyl');
    // One on another disc has the same songs, and sometimes only it was written down.
    return [...vinyl.slice(0, others.length ? SHOWN - 2 : SHOWN), ...others].slice(0, SHOWN);
}

/** The sides of a record. */
export async function sidesOf(id: string, signal: AbortSignal): Promise<SleeveSide[]> {
    const { media = [], ...release } = await ask(`/${id}?inc=recordings+artist-credits&fmt=json`, signal) as Release;
    return media.flatMap(({ tracks = [], position = 1 }) => {
        const sides = new Map<string, SleeveSong[]>();
        for (const { number = '', title = '', length, 'artist-credit': credit } of tracks) {
            // `A1`, `B2`; `AA` is the other side of a single.
            const side = /^([A-Z]{1,2})\s*-?\s*\d*$/i.exec(number)?.[1]?.toUpperCase() ?? `Disc ${position}`;
            const song = { title: tidy(title), artist: namesOf(credit) || namesOf(release['artist-credit']), seconds: (length ?? 0) / 1000 };
            const had = sides.get(side);
            if (had) had.push(song);
            else sides.set(side, [song]);
        }
        return [...sides].map(([name, songs]) => ({ name, songs }));
    });
}
