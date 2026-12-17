/**
 * A second engine in a page, off the audio thread (plan step A13, step 7): it
 * decodes the sounds the song plays, with their peaks, for the engine that
 * plays (`webCore.ts` gives them to it decoded), and it renders the song to a
 * file (`webRenderJob.ts`) as fast as it can, while the page plays on.
 *
 * Like the audio thread it reaches nothing outside the page: the engine and
 * the kinds are made with no imports, and the few ways a worker has to the
 * network are taken away before any message is read. Its bytes come from
 * the main thread, which checked each against its hash; a render's file goes
 * back to the main thread, which hands it to the person as a download.
 *
 * Messages, from the main thread:
 *   { type: 'decode', id, engine, hash, bytes }    `engine` only with the first
 *   { type: 'render', engine, job }                one render per worker; ended by terminate()
 *   { type: 'kinds', engine, kinds }               what the kinds are, before a project opens (`engineKinds`)
 * and to it:
 *   { type: 'decoded', id, line, sound } | { type: 'decoded', id, why }
 *   { type: 'kinds', answer } | { type: 'kinds', why }
 *   RenderNews (`webRenderJob.ts`)
 */

import { WebEngine, kindsAnswer, type DecodedSound, type WebKind } from './webEngine';
import { runRender, type RenderJob, type RenderNews } from './webRenderJob';

interface WorkerScope {
    onmessage: ((event: MessageEvent<Message>) => void) | null;
    postMessage(message: unknown, transfer?: Transferable[]): void;
}
const scope = globalThis as unknown as WorkerScope & Record<string, unknown>;

// No door to the network: what a worker could fetch with is gone before any bytes run.
for (const name of ['fetch', 'XMLHttpRequest', 'WebSocket', 'WebSocketStream', 'WebTransport', 'EventSource', 'importScripts']) {
    try {
        Object.defineProperty(scope, name, { value: undefined, writable: false, configurable: false });
    } catch {
        // Already not there.
    }
}

type Message =
    | { type: 'decode'; id: number; engine?: ArrayBuffer; hash: string; bytes: Uint8Array }
    | { type: 'render'; engine: ArrayBuffer; job: RenderJob }
    | { type: 'kinds'; engine: ArrayBuffer; kinds: WebKind[] };

export type Decoded = { type: 'decoded'; id: number; line: string; sound: DecodedSound } | { type: 'decoded'; id: number; why: string };

/** The engine's `kinds` answer, or why there is none. */
export type KindsSaid = { type: 'kinds'; answer: string } | { type: 'kinds'; why: string };

let engine: WebEngine | null = null;

scope.onmessage = (event) => {
    const data = event.data;
    try {
        if (data.type === 'decode') {
            if (data.engine) engine = new WebEngine(data.engine);
            if (!engine) throw new Error('no engine was given to decode with');
            const decoded = engine.decode(data.hash, data.bytes);
            if ('why' in decoded) scope.postMessage({ type: 'decoded', id: data.id, why: decoded.why } satisfies Decoded);
            else scope.postMessage({ type: 'decoded', id: data.id, ...decoded } satisfies Decoded, [decoded.sound.samples.buffer]);
        } else if (data.type === 'render') {
            runRender(new WebEngine(data.engine), data.job, (news, transfer) => scope.postMessage(news, transfer ?? []));
        } else if (data.type === 'kinds') {
            scope.postMessage({ type: 'kinds', answer: kindsAnswer(data.engine, data.kinds) } satisfies KindsSaid);
        }
    } catch (error) {
        // A trap is most often memory the engine could not grow: a song's sounds, decoded, past what a page holds.
        const why = error instanceof WebAssembly.RuntimeError ? `the engine stopped (${error.message}); a long song's sounds may need more memory than a page has` : error instanceof Error ? error.message : String(error);
        if (data.type === 'decode') scope.postMessage({ type: 'decoded', id: data.id, why } satisfies Decoded);
        else if (data.type === 'kinds') scope.postMessage({ type: 'kinds', why } satisfies KindsSaid);
        else scope.postMessage({ type: 'failed', why, notes: [] } satisfies RenderNews);
    }
};
