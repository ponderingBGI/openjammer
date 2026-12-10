/**
 * The second engine in a page, seen from the main thread (plan step A13,
 * step 7): it decodes the song's sounds for the engine that plays, and
 * renders the song to a file in a worker (`ojEngineWorker.ts`) while the page
 * plays on.
 *
 * A render is given what the page plays: the patch and the song as the
 * engine on the audio thread holds them, and the bytes they name from the
 * project's storage. Its file comes back a piece at a time and is built here
 * as a `Blob`, held once, which the browser may keep on its disk; the person
 * gets it as a download. No path is chosen and nothing is fetched.
 */

import { renderLine, type RenderAsk, type RenderFollow } from '../coreRender';
import type { Rendered } from '../coreRenderNews';
import { namedBlobs, type SoundDecoder } from './webBlobs';
import type { DecodedSound, WebKind } from './webEngine';
import type { Decoded } from './ojEngineWorker';
import type { RenderJob, RenderNews } from './webRenderJob';

/** What a render in this page is made of: given by `webCore.ts` once its engine is up. */
export interface RenderSource {
    /** The engine's module: kept here, each worker gets a copy. */
    engine: ArrayBuffer;
    kinds: WebKind[];
    /** The patch and the song the page plays now; rejects, with why, when the engine stopped. */
    snapshot(): Promise<{ patch: string; song: string }>;
    /** A blob's bytes from the project, checked against its hash; null when it does not hold them. */
    bytes(hash: string): Promise<Uint8Array | null>;
}

let source: RenderSource | null = null;

/** The page's engine is up (or gone, with null): renders are made of this. */
export function setRenderSource(next: RenderSource | null): void {
    source = next;
}

/** Make the worker: a module worker of this page's origin. */
export type WorkerMaker = () => Worker;

const makeWorker: WorkerMaker = () => new Worker(new URL('./ojEngineWorker.ts', import.meta.url), { type: 'module', name: 'oj-engine' });

/** How a render in a page ended. */
export type PageOutcome =
    | { status: 'rendered'; rendered: Rendered; file: Blob; notes: string[] }
    | { status: 'failed'; why: string; notes: string[] }
    | { status: 'cancelled'; notes: string[] };

/** A render under way: its end, and a way to stop it. */
export interface PageRender {
    done: Promise<PageOutcome>;
    cancel(): void;
}

/** The request for a render in a page: as the desktop's, without a name, since the file is a download. */
export function pageRenderLine(ask: RenderAsk): string {
    return renderLine({ ...ask, name: undefined });
}

/** Read the end of a render (`rendered seconds=... clipped=...`) as the dialog reads one from the engine. */
export function renderedOf(line: string, name: string): Rendered {
    const field = new Map(
        line
            .split(' ')
            .slice(1)
            .map((f) => [f.slice(0, f.indexOf('=')), f.slice(f.indexOf('=') + 1)] as const),
    );
    const number = (key: string) => Number(field.get(key) ?? NaN);
    return {
        id: 0,
        hash: '',
        name,
        constant: '',
        path: name,
        seconds: number('seconds'),
        main: number('main'),
        frames: number('frames'),
        rate: number('rate'),
        channels: number('channels'),
        bits: field.get('bits') ?? '',
        format: field.get('format') ?? '',
        bytes: number('bytes'),
        peak: number('peak'),
        peakDb: number('peak_db'),
        clipped: number('clipped'),
    };
}

/**
 * Render what the page plays to a file named `name`, in a worker of its own.
 * Never rejects: a failure, a cancel or a file the browser cannot hold is
 * the outcome.
 */
export function renderInPage(ask: RenderAsk, name: string, follow: RenderFollow = {}, make: WorkerMaker = makeWorker): PageRender {
    let worker: Worker | null = null;
    let finish: (outcome: PageOutcome) => void = () => {};
    let ended = false;
    const notes: string[] = [];
    const done = new Promise<PageOutcome>((resolve) => {
        finish = (outcome) => {
            if (ended) return;
            ended = true;
            worker?.terminate();
            worker = null;
            resolve(outcome);
        };
    });
    const fail = (why: string) => finish({ status: 'failed', why, notes });

    void (async () => {
        const from = source;
        if (!from) return fail('The engine in this page is not up yet.');
        let taken: { patch: string; song: string };
        try {
            taken = await from.snapshot();
        } catch (error) {
            // An engine that stopped gives no snapshot: the export says why, not an empty file.
            return fail(error instanceof Error ? error.message : String(error));
        }
        if (ended) return;
        const { patch, song } = taken;
        // The bytes the patch and the song name, each a copy of its own to hand over.
        const blobs: Record<string, Uint8Array> = {};
        for (const hash of namedBlobs(patch + song).keys()) {
            const bytes = await from.bytes(hash).catch(() => null);
            if (bytes) blobs[hash] = bytes.slice();
        }
        if (ended) return;
        const kinds = from.kinds.map((kind) => (kind.module ? { ...kind, module: kind.module.slice(0) } : kind));
        const job: RenderJob = { kinds, patch, song, blobs, request: pageRenderLine(ask) };
        const engine = from.engine.slice(0);
        const transfer: Transferable[] = [engine, ...Object.values(blobs).map((b) => b.buffer), ...kinds.flatMap((k) => (k.module ? [k.module] : []))];

        let file = new Blob([]);
        let rate = ask.rate ?? 48000;
        const type = ask.format === 'flac' ? 'audio/flac' : 'audio/wav';
        try {
            worker = make();
        } catch (error) {
            return fail(`This browser could not start the engine that writes the file: ${error instanceof Error ? error.message : String(error)}`);
        }
        worker.onerror = (event) => {
            event.preventDefault();
            fail(`The engine that writes the file stopped: ${event.message || 'the browser did not say why'}. A long song may need more memory than this page has.`);
        };
        worker.onmessage = (event: MessageEvent<RenderNews>) => {
            const news = event.data;
            switch (news.type) {
                case 'rendering':
                    rate = news.rate;
                    follow.onStarted?.(1);
                    return;
                case 'progress':
                    follow.onProgress?.(news.total > 0 ? news.made / news.total : 0, news.made / rate);
                    return;
                case 'piece':
                    // A Blob of a Blob and a piece: the browser keeps the file once, and may keep it on disk.
                    file = new Blob([file, news.bytes as BlobPart]);
                    return;
                case 'failed':
                    notes.push(...news.notes);
                    return fail(news.why);
                case 'rendered': {
                    notes.push(...news.notes);
                    for (const note of news.notes) follow.onNote?.(note);
                    const rendered = renderedOf(news.line, name);
                    try {
                        file = new Blob([news.head as BlobPart, file, news.last as BlobPart], { type });
                    } catch (error) {
                        return fail(`This browser could not hold the file of ${rendered.bytes} bytes: ${error instanceof Error ? error.message : String(error)}`);
                    }
                    if (file.size !== rendered.bytes) return fail(`The file came out ${file.size} bytes long, not the ${rendered.bytes} the engine wrote; it was not saved.`);
                    return finish({ status: 'rendered', rendered, file, notes });
                }
            }
        };
        worker.postMessage({ type: 'render', engine, job }, transfer);
    })().catch((error: unknown) => fail(error instanceof Error ? error.message : String(error)));

    return {
        done,
        cancel: () => finish({ status: 'cancelled', notes }),
    };
}

/** Hand a file to the person as a download, under `name`. */
export function downloadFile(file: Blob, name: string): void {
    const url = URL.createObjectURL(file);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = name;
    anchor.click();
    // The download holds the file; the URL can go once it started.
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

/**
 * Decodes the song's sounds in one long-lived worker, one at a time in the
 * order asked: the engine that plays is given them decoded, and never
 * decodes on the audio thread.
 */
export function soundDecoder(engine: ArrayBuffer, make: WorkerMaker = makeWorker): { decode: SoundDecoder; close(): void } {
    let worker: Worker | null = null;
    let given = false;
    let asked = 0;
    const waiting = new Map<number, (decoded: { line: string; sound: DecodedSound } | { why: string }) => void>();
    const start = (): Worker => {
        if (worker) return worker;
        const made = make();
        made.onmessage = (event: MessageEvent<Decoded>) => {
            const said = event.data;
            const resolve = waiting.get(said.id);
            waiting.delete(said.id);
            resolve?.('why' in said ? { why: said.why } : { line: said.line, sound: said.sound });
        };
        made.onerror = (event) => {
            event.preventDefault();
            // A worker that stopped answers no one: each waiting is told, and the next ask starts another.
            for (const resolve of waiting.values()) resolve({ why: `the worker that decodes sounds stopped: ${event.message || 'the browser did not say why'}` });
            waiting.clear();
            made.terminate();
            worker = null;
            given = false;
        };
        worker = made;
        return made;
    };
    return {
        decode(hash, bytes) {
            return new Promise((resolve) => {
                const id = ++asked;
                let to: Worker;
                try {
                    to = start();
                } catch (error) {
                    resolve({ why: `this browser could not start the worker that decodes sounds: ${error instanceof Error ? error.message : String(error)}` });
                    return;
                }
                waiting.set(id, resolve);
                const copy = bytes.slice();
                const first = given ? undefined : engine.slice(0);
                given = true;
                to.postMessage({ type: 'decode', id, hash, bytes: copy, engine: first }, first ? [copy.buffer, first] : [copy.buffer]);
            });
        },
        close() {
            worker?.terminate();
            worker = null;
            for (const resolve of waiting.values()) resolve({ why: 'the page closed its engine' });
            waiting.clear();
        },
    };
}
