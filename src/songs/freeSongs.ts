/**
 * Songs that their artists let everybody keep, wherever they are offered. One
 * source is one place on the web (`archive.ts`). A song is offered only when
 * its licence is understood (`licence.ts`), and its row says what that does
 * not allow.
 *
 * Nothing is asked of a source until the add-on `songs` is on: from then on
 * the words typed in the library go there.
 */

import type { Licence } from './licence';

export interface FreeSong {
    /** The page it is offered on, with what tells it from the others there: it is known by this. */
    from: string;
    title: string;
    artist: string;
    seconds: number;
    licence: Licence;
    /** What it is heard from before it is kept: small enough to begin at once. */
    hear: string;
    /** The best file there is of it. */
    file: string;
    /** `.flac`, `.wav` or `.mp3`. */
    ending: string;
    size: number;
    /** How good that file is: `24-bit`, `Lossless` or `MP3`. */
    grade: string;
}

export interface SongSource {
    name: string;
    /** The songs that fit some words, a few at a time, in the order they are shown. It looks for more only as they are asked for, and throws when it cannot be reached. */
    find: (words: string, signal: AbortSignal) => AsyncGenerator<readonly FreeSong[], void>;
}
