/**
 * How long each song was heard, by month, for a view of the artists somebody
 * plays most. It is counted here and kept here, in this browser or app, and
 * nothing of it is sent anywhere.
 *
 * A song is known by the hash of its file, or by its words where it is heard
 * without being kept. Who made it is kept apart, since that may be learned
 * later: a file is read when it comes in (`rememberSong`), and one that came
 * another way when the view is opened (`whoIsWho`).
 */

import { createStore, entries, setMany, update } from 'idb-keyval';
import { create } from 'zustand';
import { readDetails } from '../core/soundFiles';
import { songWords } from '../core/songGrid';
import { songOfWords, tidy } from '../songs/listed';

export interface Who {
    /** Empty when its file does not say it. */
    artist: string;
    title: string;
}
/** A song that was heard: for how many seconds in each month, by `2026-12`. */
export interface Play {
    heard: Readonly<Record<string, number>>;
    /** What its file is called in the project, until it is known who made it. */
    file?: string;
}

interface Plays {
    plays: ReadonlyMap<string, Play>;
    who: ReadonlyMap<string, Who>;
}
export const usePlays = create<Plays>(() => ({ plays: new Map(), who: new Map() }));

const kept = createStore('openjammer-plays', 'kept');
const [PLAY, WHO] = ['play:', 'who:'];
const lost = (error: unknown) => console.error('[plays] not kept:', error);

export const monthOf = (day: Date): string => `${day.getFullYear()}-${String(day.getMonth() + 1).padStart(2, '0')}`;
/** What a song is known by that is heard by its words alone. */
export const wordsId = ({ artist, title }: Who): string => `${artist}/${title}`;

/** All that was heard, with what other tabs counted meanwhile. */
export async function loadPlays(): Promise<void> {
    const all = await entries<string, Play | Who>(kept).catch((error: unknown) => {
        console.error('[plays] not read:', error);
        return [];
    });
    const under = <T>(head: string) => new Map(all.flatMap(([key, value]) => (key.startsWith(head) ? [[key.slice(head.length), value as T] as const] : [])));
    usePlays.setState((now) => ({ plays: new Map([...now.plays, ...under<Play>(PLAY)]), who: new Map([...now.who, ...under<Who>(WHO)]) }));
}

export async function sayWho(id: string, who: Who): Promise<void> {
    usePlays.setState((now) => ({ who: new Map(now.who).set(id, who) }));
    await setMany([[WHO + id, who]], kept).catch(lost);
}

/** Add seconds to a song. Two tabs may count at once. */
export async function addPlay(id: string, seconds: number, file?: string, now = new Date()): Promise<void> {
    const month = monthOf(now);
    await update<Play>(PLAY + id, (had) => {
        const play: Play = { ...had, ...(file ? { file } : {}), heard: { ...had?.heard, [month]: (had?.heard[month] ?? 0) + seconds } };
        usePlays.setState(({ plays }) => ({ plays: new Map(plays).set(id, play) }));
        return play;
    }, kept).catch(lost);
}

/** Who made a song, by what its file says of itself, else by what it is called. */
async function readWho(bytes: Uint8Array, file: string): Promise<Who> {
    const { artist, title } = await readDetails(async (from, to) => new Uint8Array(bytes.slice(from, to)), bytes.length);
    return artist && title ? { artist: tidy(artist), title: tidy(title) } : songOfWords(file.replace(/\.\w{2,5}$/, ''));
}

/** A song comes into the project from its file: read now, while the file is at hand. */
export function rememberSong(hash: string, bytes: Uint8Array, file: string): void {
    void readWho(bytes, file).then((who) => { if (who.artist) return sayWho(hash, who); }).catch(lost);
}

/** Learn who made the songs that were heard and came another way, one after the other. `read` answers null for a file that is not to be had now. */
export async function whoIsWho(read: (hash: string) => Promise<Uint8Array | null>): Promise<void> {
    for (const [id, { file }] of usePlays.getState().plays) {
        if (file === undefined || usePlays.getState().who.has(id)) continue;
        const bytes = await read(id).catch(() => null);
        // One that says nothing is kept as such, and not read again.
        if (bytes) await sayWho(id, await readWho(bytes, songWords(file)));
    }
}

/** A song and how much it was heard: seconds here, times in a list from elsewhere. */
export interface Heard extends Who {
    much: number;
}

/** What was heard in the months that begin with `since`: `2026-12`, `2026`, or all of them with nothing. */
export function heardSince({ plays, who }: Plays, since: string): Heard[] {
    return [...plays].flatMap(([id, { heard, file }]) => {
        const much = Object.entries(heard).reduce((sum, [month, seconds]) => (month.startsWith(since) ? sum + seconds : sum), 0);
        const { artist, title } = who.get(id) ?? songOfWords(songWords(file ?? ''));
        return much > 0 && artist ? [{ artist, title, much }] : [];
    });
}
