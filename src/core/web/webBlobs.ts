/**
 * The sounds of the page's project: the bytes its `blob:` constants name, kept
 * in the project's folder under their hash (`webStorage.ts`), and the requests
 * a served engine answers about them, answered here for the engine in the
 * page (`blobs`, `keep`, `blob` pieces, `fetch`, and the bytes `song sound`
 * reads).
 *
 * These are answered on the main thread, not on the audio thread: the bytes
 * live in the page's files, base64 is the main thread's, and a large sample is
 * hashed and written without the sound waiting. The door (`webDoor.ts`) asks,
 * with what the engine says the patch names and lacks at that moment, and
 * keeps the client's later requests behind the answer, so answers come in the
 * order they were asked.
 *
 * As `oj serve`: only bytes the patch lacks, or bytes a client said it will
 * keep (`keep`), are taken; each is checked against its hash; `fetch` gives
 * the bytes of a blob the patch names, and no others. A path is never chosen
 * by anyone but this file: a blob's file is its hash.
 */

import { BLOB_MAX, BLOB_PIECE, blobLines, parseBlobRef, sha256Hex } from '../coreLive';
import { quoteText } from '../protocol';
import { READ_ONLY } from './webDoor';
import { fromBase64 } from '../base64';
import { isBlobHash, type ProjectStorage } from './webStorage';
import type { DecodedSound } from './webEngine';

/** Decode a sound file off the audio thread (`webDecode.ts`): what the engine says of it and its samples, or why not. */
export type SoundDecoder = (hash: string, bytes: Uint8Array) => Promise<{ line: string; sound: DecodedSound } | { why: string }>;

/** What the engine said, when a request was asked: the patch's text, the hashes it lacks, and the songs its players lack. */
export interface BlobContext {
    patch: string;
    lacking: readonly string[];
    songs?: readonly string[];
}

/** The sounds that ship with Openjammer, as the desk asks after them (`shippedSounds.ts`). */
type Shipped = { has(hash: string): boolean; kept(hash: string): Promise<Uint8Array | null> };

/** An answer: its text (last line `ok` or `refused`), bytes for the engine, and lines for every client. */
export interface BlobAnswer {
    text: string;
    give?: { hash: string; bytes: Uint8Array };
    tell?: string[];
    /** Once the bytes are given, the engine's answer to this request is the answer. */
    ask?: string;
    /** A song whose file came: the engine gets it read (`webWaves.ts`), never its bytes. */
    song?: string;
    /** A sound of the song, decoded, for the engine to play: given before the text is the answer. */
    sound?: { hash: string; sound: DecodedSound };
}

/** The blobs a patch's text names: by hash, with the names and the inputs that name them. */
export function namedBlobs(patch: string): Map<string, { names: Set<string>; readers: string[] }> {
    const named = new Map<string, { names: Set<string>; readers: string[] }>();
    for (const line of patch.split('\n')) {
        const words = line.trim().split(/\s+/);
        const add = (reader: string, value: string) => {
            const ref = parseBlobRef(value);
            if (!ref) return;
            const entry = named.get(ref.hash) ?? { names: new Set<string>(), readers: [] };
            if (ref.name) entry.names.add(ref.name);
            if (reader && !entry.readers.includes(reader)) entry.readers.push(reader);
            named.set(ref.hash, entry);
        };
        if (words[0] === 'set' && words.length >= 3) add(words[1]!, words[2]!);
        else if (words[0] === 'node') {
            for (const word of words.slice(3)) {
                const eq = word.indexOf('=');
                if (eq > 0) add(`${words[1]}.${word.slice(0, eq)}`, word.slice(eq + 1));
            }
        } else for (const word of words) if (word.startsWith('blob:')) add('', word);
    }
    return named;
}

/** The blobs the engine that sounds is given for a patch: all it names but the files that only players read. */
export function givenBlobs(patch: string): string[] {
    const players = new Set([...patch.matchAll(/^\s*node (\S+) audio\.player\b/gm)].map(([, node]) => `${node}.song`));
    const plays = (readers: string[]) => readers.length > 0 && readers.every((reader) => players.has(reader));
    return [...namedBlobs(patch)].filter(([, { readers }]) => !plays(readers)).map(([hash]) => hash);
}

const refuse = (...why: string[]): BlobAnswer => ({ text: [...why.map((w) => `why ${w}`), 'refused'].join('\n') });
const ok = (...lines: string[]): BlobAnswer => ({ text: [...lines, 'ok'].join('\n') });

const UNREAD_LIBRARY = 'the library’s list could not be read, so it is not written over';

function unbase64(text: string): Uint8Array | null {
    try {
        return fromBase64(text);
    } catch {
        return null;
    }
}

/**
 * The project's blobs and the requests about them. Without storage (a page
 * that may keep no files) the bytes are held for as long as the page lives.
 */
export class BlobDesk {
    private readonly storage: ProjectStorage | null;
    private readonly id: string | null;
    /** Whether this tab may write the project's files (not when another tab holds it). */
    private readonly writes: boolean;
    /** Hash to size, of every blob the project holds. */
    private readonly stored = new Map<string, number>();
    /** Bytes held in memory: what could not be written, or every blob without storage. */
    private readonly held = new Map<string, Uint8Array>();
    /** The blobs kept for the library though no input names them. */
    private readonly library = new Set<string>();
    /** Blobs a client said it will send to be kept (`keep`). */
    private readonly keeping = new Set<string>();
    /** Pieces that came, by hash. */
    private readonly arriving = new Map<string, { size: number; parts: Uint8Array[]; had: number }>();
    /** What the project held when it was opened: only these are ever let go, so a sound added since never is. */
    private readonly found = new Set<string>();
    /** Blobs held in memory because their write failed: tried again by {@link retry}. */
    private readonly unwritten = new Set<string>();
    /** Whether the library's list was read (or there is none): until it is, no sound is let go. */
    private libraryRead = false;
    /** Whether the library's list failed to be written since it last changed. */
    private libraryUnwritten = false;
    /** The collection under way, or done: requests wait for it. */
    private collecting: Promise<unknown> = Promise.resolve();
    /** The {@link retry} under way. */
    private retrying: Promise<boolean> | null = null;
    /** Whether a failure was said and its catching up was not yet. */
    private owed = false;
    /** Called when a blob or the library could not be written: why. */
    private readonly failed: (why: string) => void;
    /** Called once everything that had failed was written. */
    private readonly caughtUp: () => void;
    /** Decodes a sound of the song off the audio thread; without one the engine reads the bytes itself. */
    private readonly decode: SoundDecoder | null;
    /** The sounds that came with the page, which no project holds. */
    private readonly shipped: Shipped | null;

    constructor(
        storage: ProjectStorage | null,
        id: string | null,
        writes: boolean,
        failed: (why: string) => void = () => {},
        caughtUp: () => void = () => {},
        decode: SoundDecoder | null = null,
        shipped: Shipped | null = null,
    ) {
        this.storage = storage;
        this.id = id;
        this.writes = writes;
        this.failed = failed;
        this.caughtUp = caughtUp;
        this.decode = decode;
        this.shipped = shipped;
    }

    /** Whether a blob or the library's list failed to be written and was not written since. */
    get behind(): boolean {
        return this.unwritten.size > 0 || this.libraryUnwritten;
    }

    /**
     * Write again what failed to be written: each held blob, then the
     * library's list. Stops at the first that fails again (said with why);
     * resolves true once nothing is behind. One at a time.
     */
    retry(): Promise<boolean> {
        if (!this.behind) {
            this.settle();
            return Promise.resolve(true);
        }
        this.retrying ??= this.writeBehind().finally(() => (this.retrying = null));
        return this.retrying;
    }

    private async writeBehind(): Promise<boolean> {
        if (!this.storage || !this.id || !this.writes) return false;
        try {
            for (const hash of [...this.unwritten]) {
                const bytes = this.held.get(hash);
                if (bytes) {
                    await this.storage.writeBlob(this.id, hash, bytes);
                    this.stored.set(hash, bytes.length);
                    this.held.delete(hash);
                }
                this.unwritten.delete(hash);
            }
            if (this.libraryUnwritten) {
                if (!this.libraryRead) throw new Error(UNREAD_LIBRARY);
                await this.storage.writeNote(this.id, 'library.json', JSON.stringify([...this.library].sort()));
                this.libraryUnwritten = false;
            }
        } catch (error) {
            this.fail(error);
            return false;
        }
        // A write that failed while these went waits for the next try.
        this.settle();
        return !this.behind;
    }

    private fail(error: unknown): void {
        this.owed = true;
        this.failed(error instanceof Error ? error.message : String(error));
    }

    /** Say it once nothing that failed is behind any more. */
    private settle(): void {
        if (!this.owed || this.behind) return;
        this.owed = false;
        this.caughtUp();
    }

    /** Read what the project holds. */
    async open(): Promise<void> {
        if (!this.storage || !this.id) return;
        for (const [hash, size] of await this.storage.listBlobs(this.id)) {
            this.stored.set(hash, size);
            this.found.add(hash);
        }
        try {
            const kept = JSON.parse((await this.storage.readNote(this.id, 'library.json')) || '[]') as unknown;
            if (!Array.isArray(kept)) return;
            for (const hash of kept) if (typeof hash === 'string' && isBlobHash(hash)) this.library.add(hash);
            this.libraryRead = true;
        } catch {
            // A library that cannot be read could name any sound: none is let go this time.
        }
    }

    /** Whether the project holds a blob. */
    has(hash: string): boolean {
        return this.stored.has(hash) || this.held.has(hash);
    }

    /** A blob's bytes, checked against its hash; null when the project does not hold them, or they are not these. */
    async bytes(hash: string): Promise<Uint8Array | null> {
        const held = this.held.get(hash);
        if (held) return held;
        if (!this.storage || !this.id || !this.stored.has(hash)) return null;
        const bytes = await this.storage.readBlob(this.id, hash);
        if (!bytes || (await sha256Hex(bytes)) !== hash) return null;
        return bytes;
    }

    /** Keep bytes whose hash was checked: in the project's files, or in memory when they cannot be written. */
    async put(hash: string, bytes: Uint8Array): Promise<void> {
        // A file of another length under this hash is not these bytes: it is written again.
        if (this.held.has(hash) || this.stored.get(hash) === bytes.length) return;
        if (this.storage && this.id && this.writes) {
            try {
                await this.storage.writeBlob(this.id, hash, bytes);
                this.stored.set(hash, bytes.length);
                return;
            } catch (error) {
                this.unwritten.add(hash);
                this.fail(error);
            }
        }
        this.held.set(hash, bytes);
    }

    /** Keep a sound the patch made, a recorder's take: in the library too, since nothing names it yet. Answers its hash. */
    async make(bytes: Uint8Array): Promise<string> {
        const hash = await sha256Hex(bytes);
        await this.collecting;
        await this.put(hash, bytes);
        await this.remember(hash);
        return hash;
    }

    /**
     * Let go of every blob the project held when it was opened that no kept
     * version names, nor the library: `names` is every kept version's patch,
     * the newest of which is the patch as it opened.
     */
    collect(names: readonly string[]): Promise<string[]> {
        const run = this.letGo(names);
        // Requests about blobs wait for it: a sound kept while one is being let go would be said kept, then gone.
        this.collecting = run.catch(() => undefined);
        return run;
    }

    private async letGo(names: readonly string[]): Promise<string[]> {
        if (!this.storage || !this.id || !this.writes || !this.libraryRead) return [];
        await this.storage.tidyBlobs(this.id).catch(() => undefined);
        const wanted = new Set<string>(this.library);
        for (const text of names) for (const hash of namedBlobs(text).keys()) wanted.add(hash);
        const gone: string[] = [];
        for (const hash of [...this.found]) {
            if (wanted.has(hash) || this.library.has(hash) || this.keeping.has(hash) || !this.stored.has(hash)) continue;
            await this.storage.deleteBlob(this.id, hash);
            this.stored.delete(hash);
            this.found.delete(hash);
            gone.push(hash);
        }
        return gone;
    }

    /** Answer a request about blobs, or null when it is not one. */
    async answer(line: string, context: BlobContext): Promise<BlobAnswer | null> {
        await this.collecting;
        const words = line.split(/\s+/);
        switch (words[0]) {
            case 'blobs':
                return words.length === 1 ? this.list(context) : null;
            case 'keep':
                return words.length === 3 ? this.keep(words[1]!, words[2]!) : refuse('expected: keep <hash> <size>');
            case 'blob':
                return this.piece(words.slice(1), context);
            case 'fetch':
                return words.length === 2 ? this.fetch(words[1]!, context) : refuse('expected: fetch <hash>');
            case 'song':
                return words[1] === 'sound' && words.length === 3 ? this.sound(words[2]!) : null;
            default:
                return null;
        }
    }

    /** `blobs`: a `stored` line for every blob the patch names and every one the project holds. */
    private list(context: BlobContext): BlobAnswer {
        const named = namedBlobs(context.patch);
        const all = new Set<string>([...named.keys(), ...this.stored.keys(), ...this.held.keys()]);
        const lines = [...all].sort().map((hash) => {
            const size = this.stored.get(hash) ?? this.held.get(hash)?.length ?? 0;
            const where = this.has(hash) ? 'here' : this.shipped?.has(hash) ? 'shipped' : 'missing';
            const of = named.get(hash);
            const name = of ? ([...of.names][0] ?? '') : '';
            const readers = of?.readers.length ? of.readers.join(',') : '-';
            return `stored ${hash} ${size} ${where} ${quoteText(name)} ${readers}`;
        });
        return ok(...lines);
    }

    private async keep(hash: string, size: string): Promise<BlobAnswer> {
        if (!isBlobHash(hash)) return refuse(`'${hash}' is not a hash: 64 small hex digits`);
        const bytes = Number(size);
        if (!/^\d+$/.test(size)) return refuse('the size is a whole number');
        if (bytes > BLOB_MAX) return refuse(`${bytes} bytes is more than a blob may hold (${BLOB_MAX} bytes)`);
        // The library is the project's: a tab that does not hold it adds nothing (with no storage, all is memory).
        if (this.storage && this.id && !this.writes) return refuse(READ_ONLY);
        if (this.has(hash)) {
            await this.remember(hash);
            return ok(`kept ${hash}`);
        }
        this.keeping.add(hash);
        return ok(`keeping ${hash}`);
    }

    /** One `blob <hash> <size> <offset> <base64>` piece; the last one checks, keeps and gives the whole. */
    private async piece(words: string[], context: BlobContext): Promise<BlobAnswer> {
        const [hash, sizeWord, offsetWord, text = ''] = words;
        if (!hash || !sizeWord || !offsetWord || words.length > 4) return refuse('expected: blob <hash> <size> <offset> <base64>');
        if (!isBlobHash(hash)) return refuse(`'${hash}' is not a hash: 64 small hex digits`);
        if (!/^\d+$/.test(sizeWord) || !/^\d+$/.test(offsetWord)) return refuse('the size and the offset are whole numbers');
        const size = Number(sizeWord);
        const offset = Number(offsetWord);
        const song = context.songs?.includes(hash) ?? false;
        const lacking = song || context.lacking.includes(hash);
        if (!lacking && !this.keeping.has(hash)) return refuse(`the patch does not lack blob ${hash}`);
        if (size > BLOB_MAX) return refuse(`${size} bytes is more than a blob may hold (${BLOB_MAX} bytes)`);
        const piece = unbase64(text);
        if (!piece || piece.length > BLOB_PIECE) return refuse('the piece is not base64');
        const came = this.arriving.get(hash) ?? { size, parts: [], had: 0 };
        if (offset !== came.had || came.size !== size || came.had + piece.length > size || (piece.length === 0 && size > 0)) {
            this.arriving.delete(hash);
            return refuse(`blob ${hash}: the piece at ${offset} does not follow the ${came.had} bytes that came, so they are let go`);
        }
        came.parts.push(piece);
        came.had += piece.length;
        this.arriving.set(hash, came);
        if (came.had < size) return ok();
        this.arriving.delete(hash);
        const bytes = new Uint8Array(size);
        let at = 0;
        for (const part of came.parts) {
            bytes.set(part, at);
            at += part.length;
        }
        if ((await sha256Hex(bytes)) !== hash) {
            this.keeping.delete(hash);
            return refuse(`blob ${hash}: the bytes that came are not the ones its hash names, so they are let go`);
        }
        await this.put(hash, bytes);
        // A client that said `keep` asked for the library, whether or not the patch lacks it too.
        const kept = this.keeping.delete(hash);
        if (kept) await this.remember(hash);
        if (!lacking) return { ...ok(), tell: [`kept ${hash}`] };
        return { ...ok(), ...(context.lacking.includes(hash) ? { give: { hash, bytes } } : {}), ...(song ? { song: hash } : {}) };
    }

    /** `fetch`: the bytes of a blob the patch names, as `blob` lines. */
    private async fetch(hash: string, context: BlobContext): Promise<BlobAnswer> {
        if (!isBlobHash(hash)) return refuse(`'${hash}' is not a hash: 64 small hex digits`);
        if (!namedBlobs(context.patch).has(hash)) return refuse(`the patch names no blob ${hash}`);
        // A shipped sound still on its way is not waited for: the client's next requests, its edits too, wait behind this answer.
        const bytes = (await this.bytes(hash)) ?? (await this.shipped?.kept(hash));
        if (!bytes) return refuse(`the bytes of blob ${hash} are not here either`);
        return ok(...blobLines(hash, bytes));
    }

    /**
     * `song sound`: what the song says of a sound the project holds. It is
     * decoded here, off the audio thread, and goes to the engine decoded;
     * without a decoder its bytes go and the engine reads them. Only bytes
     * the project holds, by their hash: a file is never named.
     */
    private async sound(hash: string): Promise<BlobAnswer> {
        if (!isBlobHash(hash)) return refuse(`'${hash}' is not a hash: 64 small hex digits`);
        const bytes = await this.bytes(hash);
        if (!bytes) return refuse(`no blob ${hash} is kept in this project`);
        if (!this.decode) return { text: '', give: { hash, bytes }, ask: `song sound ${hash}` };
        const decoded = await this.decode(hash, bytes);
        if ('why' in decoded) return refuse(decoded.why);
        return { ...ok(decoded.line), sound: { hash, sound: decoded.sound } };
    }

    /** Keep a blob for the library from now on; a list whose write failed is written again. */
    private async remember(hash: string): Promise<void> {
        if (this.library.has(hash) && !this.libraryUnwritten) return;
        this.library.add(hash);
        if (!this.storage || !this.id || !this.writes) return;
        try {
            if (!this.libraryRead) throw new Error(UNREAD_LIBRARY);
            await this.storage.writeNote(this.id, 'library.json', JSON.stringify([...this.library].sort()));
            this.libraryUnwritten = false;
            this.settle();
        } catch (error) {
            this.libraryUnwritten = true;
            this.fail(error);
        }
    }
}
