/**
 * What was found in a song or a sample: its tempo, its first downbeat, its hits
 * and its wave in three bands (`wave <hash>`, `core/docs/service.md`). Asked once for
 * each file; one that is still looked at is asked again when the engine says
 * it was (`waved`).
 */

import { useEffect, useSyncExternalStore } from 'react';
import { fromBase64 } from './base64';
import type { CoreSession } from './CoreSession';

export interface FoundSong {
    seconds: number;
    /** 0 when no beat was found. */
    bpm: number;
    first: number;
    /** Such as `Am` or `Db`, null when none can be told. */
    key: string | null;
    /** How loud it is, in LUFS, -70 for silence, and its highest sample, 1 at full scale. */
    loud: number;
    peak: number;
    /** For each 150th of a second the peak of the lows, the mids and the highs, 0 to 255. */
    bands: Uint8Array;
    /** When its strong attacks begin, in seconds, the strongest first. */
    hits: number[];
}

/** A song that is read, one that cannot be, with why, or one that is still looked at. */
export type SongRead = FoundSong | { why: string } | null;

/** The lines of an answer to `wave`, read. Null while the song waits. */
export function parseWave(lines: ReadonlyArray<{ head: string; rest: string }>): FoundSong | null {
    const said = lines.find((line) => line.head === 'wave')?.rest ?? '';
    const fields = new Map(said.split(' ').slice(1).map((pair) => pair.split('=') as [string, string]));
    const number = (key: string) => Number(fields.get(key) ?? 0) || 0;
    if (!fields.has('frames') || !number('rate')) return null;
    const pieces = lines.filter((line) => line.head === 'bands').map((line) => {
        const [offset, text = ''] = line.rest.split(' ');
        return { offset: Number(offset), bytes: fromBase64(text) };
    });
    const bands = new Uint8Array(pieces.reduce((most, { offset, bytes }) => Math.max(most, offset + bytes.length), 0));
    for (const { offset, bytes } of pieces) bands.set(bytes, offset);
    const hits = lines.find((line) => line.head === 'hits')?.rest.split(' ').map((frame) => Number(frame) / number('rate')) ?? [];
    return { seconds: number('frames') / number('rate'), bpm: number('bpm'), first: number('first'), key: (fields.get('key') ?? '-').replace('-', '') || null, loud: number('loud'), peak: number('peak'), bands, hits };
}

/** The same of the engine's own lines. */
export const waveOf = (lines: string): FoundSong | null => parseWave(lines.split('\n').map((line) => ({ head: line.split(' ', 1)[0]!, rest: line.slice(line.indexOf(' ') + 1) })));

/** The songs of one session. */
class Songs {
    private readonly read = new Map<string, SongRead>();
    private readonly listeners = new Set<() => void>();
    private readonly session: CoreSession;

    constructor(session: CoreSession) {
        this.session = session;
        session.on('waved', (hash) => { if (this.read.has(hash)) void this.ask(hash); });
        // A page's engine started again, or a file that came: what was refused may be there now.
        session.on('loaded', () => { for (const [hash, song] of this.read) if (!song || 'why' in song) void this.ask(hash); });
    }

    get = (hash: string): SongRead => this.read.get(hash) ?? null;

    subscribe = (changed: () => void) => {
        this.listeners.add(changed);
        return () => { this.listeners.delete(changed); };
    };

    want(hash: string): void {
        const song = this.read.get(hash);
        if (song === undefined || (song && 'why' in song)) void this.ask(hash);
    }

    private async ask(hash: string): Promise<void> {
        if (!this.read.has(hash)) this.read.set(hash, null);
        const answer = await this.session.request(`wave ${hash}`);
        if (answer.gone) return;
        // Refused as `blob <hash> cannot be drawn: <why>`: why is the sentence for a person.
        const why = answer.reasons.join('; ').replace(/^blob [0-9a-f]+ cannot be drawn: /, '');
        this.read.set(hash, answer.ok ? parseWave(answer.lines) : { why: why.charAt(0).toUpperCase() + why.slice(1) });
        for (const changed of this.listeners) changed();
    }
}

const songs = new WeakMap<CoreSession, Songs>();
function songsOf(session: CoreSession): Songs {
    let found = songs.get(session);
    if (!found) songs.set(session, (found = new Songs(session)));
    return found;
}

const nothing = () => () => {};

/** What was found in the song a hash names. `here`: its bytes are, or came. */
export function useSong(session: CoreSession | undefined, hash: string | undefined, here: boolean): SongRead {
    const all = session && songsOf(session);
    useEffect(() => { if (all && hash && here) all.want(hash); }, [all, hash, here]);
    return useSyncExternalStore(all?.subscribe ?? nothing, () => (all && hash ? all.get(hash) : null));
}

/** What was found in a song that was looked at already: null when nothing can be, undefined when nobody has looked. */
export function foundSong(session: CoreSession, hash: string): FoundSong | null | undefined {
    const song = songsOf(session).get(hash);
    return song ? ('why' in song ? null : song) : undefined;
}

/** What was found in a song, once it was looked at, or null after `within` milliseconds. */
export async function findSong(session: CoreSession, hash: string, within: number): Promise<FoundSong | null> {
    const all = songsOf(session);
    all.want(hash);
    return new Promise((resolve) => {
        const look = () => {
            const song = all.get(hash);
            if (song) end('why' in song ? null : song);
        };
        const end = (song: FoundSong | null) => { off(); clearTimeout(timer); resolve(song); };
        const off = all.subscribe(look);
        const timer = setTimeout(() => end(null), within);
        look();
    });
}
