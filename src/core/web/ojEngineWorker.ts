/**
 * A second engine in a page, off the audio thread (plan step A13): it decodes
 * the sounds the song plays, with their peaks, for the engine that plays
 * (`webCore.ts` gives them to it decoded), so the audio thread never decodes.
 *
 * Like the audio thread it reaches nothing outside the page: the engine is
 * made with no imports, and the few ways a worker has to the network are
 * taken away before any message is read. Its bytes come from the main
 * thread, which checked each against its hash.
 *
 * Messages, from the main thread:
 *   { type: 'decode', id, engine, hash, bytes }    `engine` only with the first
 * and to it:
 *   { type: 'decoded', id, line, sound } | { type: 'decoded', id, why }
 */

import { WebEngine, type DecodedSound } from './webEngine';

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

type Message = { type: 'decode'; id: number; engine?: ArrayBuffer; hash: string; bytes: Uint8Array };

export type Decoded = { type: 'decoded'; id: number; line: string; sound: DecodedSound } | { type: 'decoded'; id: number; why: string };

let engine: WebEngine | null = null;

scope.onmessage = (event) => {
    const data = event.data;
    try {
        if (data.engine) engine = new WebEngine(data.engine);
        if (!engine) throw new Error('no engine was given to decode with');
        const decoded = engine.decode(data.hash, data.bytes);
        if ('why' in decoded) scope.postMessage({ type: 'decoded', id: data.id, why: decoded.why } satisfies Decoded);
        else scope.postMessage({ type: 'decoded', id: data.id, ...decoded } satisfies Decoded, [decoded.sound.samples.buffer]);
    } catch (error) {
        const why = error instanceof Error ? error.message : String(error);
        scope.postMessage({ type: 'decoded', id: data.id, why } satisfies Decoded);
    }
};
