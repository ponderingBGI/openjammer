/** What a list of songs says (`lists.ts`), and tables as the services and DJ programs write them. */

/** A song as a list names it. */
export interface ListedSong {
    title: string;
    /** Empty where the list does not say it. */
    artist: string;
    seconds?: number;
    /** What its file is called, where the list says that. */
    file?: string;
    /** How often the person heard it where the list comes from. */
    times?: number;
}
export interface SongList {
    name: string;
    songs: readonly ListedSong[];
}

/** Longer than this is no name of a song. */
const LONGEST = 500;
/** Words of a file as they are kept and compared: on one line, not endless, and nothing in them that no address can hold. */
export const tidy = (words: string): string => words.replace(/\s+/g, ' ').trim().slice(0, LONGEST).replace(/\p{Surrogate}/gu, '');

/** `Artist - Title`, and any other words as a title. */
export function songOfWords(words: string): ListedSong {
    const all = tidy(words);
    const [, artist = '', title = ''] = /^(.+?) [-–—] (.+)$/.exec(all) ?? [];
    return title ? { title, artist } : { title: all, artist: '' };
}

/** The rows of a table, each its fields, whatever stands between them. */
export function readTable(text: string): string[][] {
    const head = text.slice(0, text.search(/\r?\n|$/));
    const between = ['\t', ';', ','].reduce((most, sign) => (head.split(sign).length > head.split(most).length ? sign : most), ',');
    const rows: string[][] = [];
    let row: string[] = [];
    let at = 0;
    while (at < text.length) {
        let field = '';
        if (text[at] === '"') {
            for (at++; at < text.length; at++) {
                if (text[at] !== '"') field += text[at];
                else if (text[at + 1] === '"') field += text[at++];
                else break;
            }
            at++;
        }
        const from = at;
        while (at < text.length && text[at] !== between && text[at] !== '\n' && text[at] !== '\r') at++;
        row.push((field + text.slice(from, at)).trim());
        if (text[at] === between) {
            at++;
            // Nothing after the last one is a field too.
            if (at < text.length) continue;
            row.push('');
        }
        if (text[at] === '\r') at++;
        if (text[at] === '\n') at++;
        if (row.some(Boolean)) rows.push(row);
        row = [];
    }
    return rows;
}

/** What the columns of a table are called by the services and DJ programs that write them, in small letters without signs. */
const COLUMNS = {
    title: ['song title', 'track title', 'track name', 'song name', 'title', 'track', 'song', 'name', 'titel', 'titre'],
    artist: ['artist name s', 'artist name 1', 'artist names', 'artist name', 'track artist', 'artists', 'artist', 'creator', 'performer', 'kunstler', 'interpret', 'artiste'],
    seconds: ['duration ms', 'track duration ms', 'duration', 'length', 'time', 'total time', 'seconds'],
    list: ['playlist name', 'playlist title', 'playlist'],
    file: ['location', 'file name', 'filename', 'file', 'path'],
    id: ['video id'],
    times: ['play count', 'plays', 'times played', 'dj play count'],
} as const;
export type Column = keyof typeof COLUMNS;
/** Words as they are compared: small letters and figures. */
export const plain = (words: string) => words.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

/** Where the columns of a table are, or null when its first row does not say that it is a list of songs. */
export function columnsOf(head: readonly string[]): Partial<Record<Column, number>> | null {
    const names = head.map(plain);
    const columns: Partial<Record<Column, number>> = {};
    for (const [column, called] of Object.entries(COLUMNS) as Array<[Column, readonly string[]]>) {
        const at = called.map((name) => names.indexOf(name)).find((n) => n >= 0);
        if (at !== undefined) columns[column] = at;
    }
    return columns.title !== undefined || columns.id !== undefined ? columns : null;
}
