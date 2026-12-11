/**
 * The second engine in a page, seen from the main thread (plan step A13): it
 * decodes the song's sounds, with their peaks, in a worker
 * (`ojEngineWorker.ts`), and the engine that plays on the audio thread is
 * given them decoded. It never decodes there: a long sound would hold up the
 * blocks after it.
 */

import type { SoundDecoder } from './webBlobs';
import type { DecodedSound } from './webEngine';
import type { Decoded } from './ojEngineWorker';

/** Make the worker: a module worker of this page's origin. */
export type WorkerMaker = () => Worker;

/** The engine's worker of this page: one decodes, and each render (`webRender.ts`) has its own. */
export const makeWorker: WorkerMaker = () => new Worker(new URL('./ojEngineWorker.ts', import.meta.url), { type: 'module', name: 'oj-engine' });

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
