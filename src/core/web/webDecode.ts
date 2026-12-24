/**
 * The page's workers, seen from the main thread (plan step A13). One decodes
 * the song's sounds, with their peaks (`ojEngineWorker.ts`, `soundFiles.ts`),
 * and the engine that plays on the audio thread is given them decoded: a long
 * sound would hold up the blocks after it there.
 */

import type { SoundFilesModule } from './soundFiles';
import type { SoundDecoder } from './webBlobs';
import { reasons, type DecodedSound, type WebKind } from './webEngine';
import type { Decoded, KindsSaid } from './ojEngineWorker';
import { parseKind, type Kind } from '../protocol';

/** Make the worker: a module worker of this page's origin. */
export type WorkerMaker = () => Worker;

/** The engine's worker of this page: one decodes, and each render (`webRender.ts`) has its own. */
export const makeWorker: WorkerMaker = () => new Worker(new URL('./ojEngineWorker.ts', import.meta.url), { type: 'module', name: 'oj-engine' });

/**
 * Decodes the song's sounds in one long-lived worker, one at a time in the
 * order asked: the engine that plays is given them decoded, and never
 * decodes on the audio thread.
 */
export function soundDecoder(files: SoundFilesModule, make: WorkerMaker = makeWorker): { decode: SoundDecoder; close(): void } {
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
        async decode(hash, bytes) {
            let module: ArrayBuffer;
            try {
                module = await files();
            } catch (error) {
                return { why: `what reads sound files could not be loaded: ${error instanceof Error ? error.message : String(error)}`, absent: true };
            }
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
                const first = given ? undefined : module.slice(0);
                given = true;
                to.postMessage({ type: 'decode', id, hash, bytes: copy, files: first }, first ? [copy.buffer, first] : [copy.buffer]);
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

/**
 * The kinds as the engine says them, asked of an engine of its own in a
 * worker that ends with the answer: what an import needs before the page's
 * project opens (`webCoreMode.ts`). Only the manifests and the patches inside
 * go; no kind's module runs. Each is marked shipped, as the door says them.
 */
export function engineKinds(engine: ArrayBuffer, kinds: readonly WebKind[], make: WorkerMaker = makeWorker): Promise<Map<string, Kind>> {
    return new Promise((resolve, reject) => {
        const worker = make();
        const end = (then: () => void) => {
            worker.terminate();
            then();
        };
        worker.onmessage = (event: MessageEvent<KindsSaid>) => {
            const said = event.data;
            if ('why' in said) return end(() => reject(new Error(said.why)));
            const lines = said.answer.split('\n');
            if (lines.at(-1) !== 'ok') return end(() => reject(new Error(`the engine did not say its kinds: ${reasons(said.answer).join('; ') || said.answer}`)));
            const known = new Map<string, Kind>();
            for (const line of lines) {
                const kind = line.startsWith('kind ') ? parseKind(line.slice(5)) : null;
                if (kind) known.set(kind.id, { ...kind, shipped: true });
            }
            end(() => resolve(known));
        };
        worker.onerror = (event) => {
            event.preventDefault();
            end(() => reject(new Error(`the worker that reads the kinds stopped: ${event.message || 'the browser did not say why'}`)));
        };
        const bytes = engine.slice(0);
        // Without their modules: the kinds' manifests and patches say them (`kindsAnswer`).
        worker.postMessage({ type: 'kinds', engine: bytes, kinds: kinds.map(({ id, manifest, inside }) => ({ id, manifest, ...(inside !== undefined ? { inside } : {}) })) }, [bytes]);
    });
}
