/**
 * The songs that `audio.player` plays in a page, read off the audio thread:
 * a worker (`ojEngineWorker.ts`) decodes the file the project keeps, looks
 * for its beat and draws its wave, with the same code as a served engine
 * (`core/oj-player`). The engine that sounds never gets the file: it gets
 * the song part by part as it is decoded, so a song starts before it is
 * wholly read, and the processor gives it at most one part a block.
 *
 * What was found answers `wave <hash>` too: at once when the song was read,
 * and else with `wave <hash> waits`; every client then hears `waved <hash>`.
 */

import { sha256Hex } from '../coreLive';
import type { SoundFilesModule } from './soundFiles';
import type { BlobAnswer } from './webBlobs';
import { makeWorker, type WorkerMaker } from './webDecode';
import type { SongNews } from './webEngine';

/** What the worker is asked: what reads files (`soundFiles.ts`) only with the first song. */
export interface WaveJob {
    type: 'wave';
    files?: ArrayBuffer;
    hash: string;
    bytes: Uint8Array;
    /** Whether its parts are wanted, or only what is found in it. */
    play: boolean;
}

/** What the worker says of the song it reads: its news in order, the last with what `wave <hash>` answers. */
export interface WaveSaid {
    type: 'wave';
    news: SongNews;
    /** The `wave` and `bands` lines, once it was read. */
    lines?: string;
}

/** The songs whose lines are kept: about 150 kB for five minutes. */
const KEPT = 64;

export class SongReader {
    private readonly files: SoundFilesModule;
    private readonly bytes: (hash: string) => Promise<Uint8Array | null>;
    private readonly give: (hash: string, news: SongNews) => void;
    private readonly told: (line: string) => void;
    private readonly make: WorkerMaker;
    private worker: Worker | null = null;
    /** The songs to read, first to last; the first is being read. */
    private jobs: { hash: string; play: boolean; bytes?: Uint8Array }[] = [];
    /** Whether the first of them is with the worker, or its bytes are on their way. */
    private busy = false;
    /** Counts the songs begun: one whose bytes come after it was put off is not sent. */
    private turn = 0;
    /** The answers to `wave`, oldest first: the lines, or why there are none. */
    private readonly found = new Map<string, { lines: string } | { why: string }>();
    /** The songs a client waits to hear `waved` of. */
    private readonly asked = new Set<string>();
    /** Who looks at a song that no project keeps. */
    private readonly looks = new Map<string, (() => void)[]>();

    /**
     * @param files brings what reads files
     * @param bytes a file the project keeps, or null
     * @param give a song's news for the engine that sounds
     * @param told a line for every client
     */
    constructor(files: SoundFilesModule, bytes: (hash: string) => Promise<Uint8Array | null>, give: (hash: string, news: SongNews) => void, told: (line: string) => void, make: WorkerMaker = makeWorker) {
        this.files = files;
        this.bytes = bytes;
        this.give = give;
        this.told = told;
        this.make = make;
    }

    /** Read these for the players that lack them, before any that are only to be drawn. */
    play(hashes: readonly string[]): void {
        for (const hash of hashes) {
            if (this.jobs.some((job) => job.play && job.hash === hash)) continue;
            // The one being read stays first, unless it is only drawn: a player never waits for a drawing.
            if (this.busy && !this.jobs[0]!.play) this.end();
            const behind = this.jobs.findIndex((job) => !job.play);
            this.jobs.splice(behind < 0 ? this.jobs.length : behind, 0, { hash, play: true });
        }
        void this.next();
    }

    /** `wave <hash>`: what was found in the song, or that it is being looked at. */
    async answer(line: string): Promise<BlobAnswer> {
        const [, hash = '', ...rest] = line.split(/\s+/);
        if (!/^[0-9a-f]{64}$/.test(hash) || rest.length) return { text: 'why expected: wave <hash>\nrefused' };
        const known = this.found.get(hash);
        if (known) return { text: 'why' in known ? `why blob ${hash} cannot be drawn: ${known.why}\nrefused` : `${known.lines}\nok` };
        if (!this.jobs.some((job) => job.hash === hash)) {
            if (!(await this.bytes(hash))) return { text: `why no blob ${hash} is kept in this project\nrefused` };
            this.jobs.push({ hash, play: false });
        }
        this.asked.add(hash);
        void this.next();
        return { text: `wave ${hash} waits\nok` };
    }

    /** The same lines for a song that no project keeps, or null where nothing was found. A player that comes to play it has them then. */
    async look(bytes: Uint8Array): Promise<string | null> {
        const hash = await sha256Hex(bytes);
        if (!this.found.has(hash)) {
            await new Promise<void>((resolve) => {
                const looks = this.looks.get(hash) ?? [];
                this.looks.set(hash, [...looks, resolve]);
                if (!looks.length) this.jobs.push({ hash, play: false, bytes });
                void this.next();
            });
        }
        const found = this.found.get(hash);
        return found && 'lines' in found ? found.lines : null;
    }

    close(): void {
        this.end();
        this.jobs = [];
        for (const looks of this.looks.values()) for (const resolve of looks) resolve();
    }

    /** Stop the worker; the next song starts another. */
    private end(): void {
        this.worker?.terminate();
        this.worker = null;
        this.busy = false;
        this.turn++;
    }

    private async next(): Promise<void> {
        const job = this.jobs[0];
        if (this.busy || !job) return;
        this.busy = true;
        const turn = ++this.turn;
        const [bytes, files] = await Promise.all([job.bytes ?? this.bytes(job.hash), this.files().catch(() => null)]);
        // Another came before it meanwhile.
        if (turn !== this.turn) return;
        // Asked for again once they came.
        if (!bytes || !files) return this.done({ lost: true });
        try {
            const first = this.worker ? undefined : files.slice(0);
            this.worker ??= this.start();
            const copy = bytes.slice();
            this.worker.postMessage({ type: 'wave', files: first, hash: job.hash, play: job.play, bytes: copy } satisfies WaveJob, first ? [copy.buffer, first] : [copy.buffer]);
        } catch (error) {
            this.stopped(`this browser could not start the worker that reads songs: ${error instanceof Error ? error.message : String(error)}`);
        }
    }

    private start(): Worker {
        const made = this.make();
        made.onmessage = (event: MessageEvent<WaveSaid>) => {
            const { news, lines } = event.data;
            if (this.worker !== made) return;
            if ('why' in news) this.done(news);
            else if (lines !== undefined) this.done(news, { lines });
            else if (this.jobs[0]!.play) this.give(this.jobs[0]!.hash, news);
        };
        made.onerror = (event) => {
            event.preventDefault();
            if (this.worker === made) this.stopped(`the worker that reads songs stopped: ${event.message || 'the browser did not say why'}`);
        };
        return made;
    }

    /** The worker is gone: the song it read is not played, and the next starts another. */
    private stopped(why: string): void {
        this.end();
        this.done({ why });
    }

    /** The last news of the song being read: whoever waits hears of it, and the next is read. */
    private done(news: SongNews, found: { lines: string } | { why: string } | null = 'why' in news ? news : null): void {
        const { hash, play } = this.jobs.shift()!;
        if (play) this.give(hash, news);
        if (found) {
            this.found.set(hash, found);
            if (this.found.size > KEPT) this.found.delete(this.found.keys().next().value!);
        }
        if (this.asked.delete(hash)) this.told(`waved ${hash}`);
        for (const resolve of this.looks.get(hash) ?? []) resolve();
        this.looks.delete(hash);
        this.busy = false;
        void this.next();
    }
}
