/**
 * A render in a page, driven (plan step A13, step 7): a second `oj-web`, in a
 * worker of its own (`ojEngineWorker.ts`), is given the patch, the song and
 * the bytes they name, renders them block by block as fast as it can, and
 * hands the file back a piece at a time (`core/oj-web/src/render.rs`).
 *
 * Pure: no worker, no DOM. The worker runs it; tests run it in Node with the
 * same engine module, and compare its file with the one `oj render` writes.
 *
 * The samples are never held whole: the engine writes each block into the
 * file as it goes, and the pieces leave here once they reach {@link PIECE}
 * bytes. Who receives them (`webRender.ts`) holds the file once.
 */

import { readPhoto } from './pictureEngine';
import type { SoundFiles } from './soundFiles';
import { WebEngine, reasons, type WebKind } from './webEngine';

/** What a render is made of. */
export interface RenderJob {
    kinds: WebKind[];
    /** The project's own kinds (its groups), as `own` lines without the word; none for a project without. */
    own?: string;
    /** The patch as the engine that plays holds it (`snapshotOf`). */
    patch: string;
    song: string;
    /** The bytes the patch, the patches inside its kinds and the song name, by hash: only these. */
    blobs: Record<string, Uint8Array>;
    /** `render <seconds>|song [tail=] [rate=] [bits=] [format=]`: a page names no file. */
    request: string;
}

/** What a render says while it runs, in order. */
export type RenderNews =
    | { type: 'rendering'; line: string; rate: number }
    | { type: 'progress'; made: number; total: number }
    /** Bytes of the file, after its head and before the last ones. */
    | { type: 'piece'; bytes: Uint8Array }
    /** The end: the head of the file goes before every piece, the last bytes after. */
    | { type: 'rendered'; line: string; head: Uint8Array; last: Uint8Array; notes: string[] }
    | { type: 'failed'; why: string; notes: string[] };

/** Pieces of the file leave in about this many bytes, so they are few. */
const PIECE = 1 << 20;
/** Progress is said at most this often, in ms. */
const PROGRESS_MS = 100;

/** What the patch said as it rendered that a person should read: its problems and what failed. */
function notesOf(told: string, notes: string[]): void {
    for (const line of told.split('\n')) {
        const found = /^(problem|failed) (.*)$/.exec(line);
        if (found && !notes.includes(found[2]!)) notes.push(found[2]!);
    }
}

/**
 * Render a job in a fresh engine, saying each step to `post`. Never throws:
 * what goes wrong is the `failed` news. Pieces are posted with their buffer
 * to transfer. Without `files` a job with a sound to read fails: its file
 * would leave that sound out.
 */
export async function runRender(engine: WebEngine, files: SoundFiles | null, job: RenderJob, post: (news: RenderNews, transfer?: Transferable[]) => void, now: () => number = Date.now): Promise<void> {
    const notes: string[] = [];
    const fail = (why: string) => post({ type: 'failed', why, notes });
    // A kind the page cannot run is silent here as it is when the page plays.
    notes.push(...engine.loadKinds(job.kinds));
    // The groups before the nodes of them. One that cannot be taken is said by the patch, which needs it.
    if (job.own?.trim()) engine.say(`own load\n${job.own}`);
    const loaded = engine.say(`load\n${job.patch}`);
    if (!loaded.endsWith('ok')) return fail(`the patch did not load: ${reasons(loaded).join('; ')}`);
    if (job.song.trim()) {
        const sung = engine.say(`song load\n${job.song}`);
        if (!sung.endsWith('ok')) return fail(`the song did not load: ${reasons(sung).join('; ')}`);
    }
    const unread = 'what reads sound files could not be fetched: go online and export again';
    // The bytes the patch names, and the sounds its players and the song play, decoded here.
    const missing = engine.say('missing');
    for (const [, what, hash] of missing.matchAll(/^missing (blob|sound|wave):([0-9a-f]{64})/gm)) {
        const bytes = job.blobs[hash!];
        if (what === 'blob') {
            const given = bytes ? engine.give(hash!, bytes) : 'refused';
            if (given !== 'ok') notes.push(`this page does not hold the bytes of blob:${hash}, so what reads them is silent`);
            continue;
        }
        if (what === 'wave') {
            if (bytes && !files) return fail(unread);
            if (bytes) for (const { news } of files!.readSong(hash!, bytes)) engine.giveSong(hash!, news);
            else engine.giveSong(hash!, { why: 'this page does not hold its bytes' });
            continue;
        }
        if (!bytes) {
            engine.unplayable(hash!, 'this page does not hold its bytes');
            continue;
        }
        if (!files) return fail(unread);
        const decoded = files.decode(hash!, bytes);
        if ('why' in decoded) {
            engine.unplayable(hash!, decoded.why);
            continue;
        }
        // One there is no room for is said with the file, as one that cannot be read is.
        const given = engine.giveSound(hash!, decoded.sound);
        if (given !== 'ok') engine.unplayable(hash!, reasons(given).join('; ') || given);
    }

    const started = engine.say(job.request);
    if (!started.endsWith('ok')) return fail(reasons(started).join('; ') || 'the engine refused the render');
    const line = started.split('\n')[0]!;
    post({ type: 'rendering', line, rate: Number(/ rate=(\d+)/.exec(line)?.[1] ?? 48000) });

    let piece = new Uint8Array(PIECE);
    let filled = 0;
    const send = () => {
        if (!filled) return;
        const bytes = filled === piece.length ? piece : piece.slice(0, filled);
        post({ type: 'piece', bytes }, [bytes.buffer]);
        piece = new Uint8Array(PIECE);
        filled = 0;
    };
    const keep = (bytes: Uint8Array) => {
        let at = 0;
        while (at < bytes.length) {
            const n = Math.min(bytes.length - at, piece.length - filled);
            piece.set(bytes.subarray(at, at + n), filled);
            filled += n;
            at += n;
            if (filled === piece.length) send();
        }
    };

    let said = now();
    for (;;) {
        const answer = engine.say('render next');
        if (!answer.endsWith('ok')) {
            notesOf(engine.say('told'), notes);
            return fail(reasons(answer).join('; ') || 'the render stopped');
        }
        const first = answer.split('\n')[0]!;
        const frames = /^frames (\d+) made=(\d+) total=(\d+)/.exec(first);
        if (!frames) {
            // `rendered ...`: the head of the file, then its last bytes.
            const bytes = engine.bytesView();
            const head = Number(/ head=(\d+)/.exec(first)?.[1] ?? 0);
            const last = bytes.slice(head);
            const top = bytes.slice(0, head);
            send();
            notesOf(engine.say('told'), notes);
            post({ type: 'rendered', line: first, head: top, last, notes }, [top.buffer, last.buffer]);
            return;
        }
        keep(engine.bytesView());
        engine.block(Number(frames[1]));
        // A photo the patch reads is waited for, so what is made of it is in from the next block on.
        for (let file = engine.photoWanted(); file; file = engine.photoWanted()) await readPhoto(engine, file);
        if (now() - said >= PROGRESS_MS) {
            said = now();
            post({ type: 'progress', made: Number(frames[2]), total: Number(frames[3]) });
            notesOf(engine.say('told'), notes);
        }
    }
}
