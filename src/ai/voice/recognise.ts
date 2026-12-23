/** The page's side of the recogniser: it is started when it is first needed, and let go when it has long not been. */

import type { FromRecogniser, ToRecogniser } from './recogniser.worker';

/** It holds some 200 MB while it is there. */
const LET_GO_AFTER_MS = 10 * 60_000;

interface Heard {
    done: (words: string) => void;
    failed: (error: Error) => void;
    onFetched?: (share: number) => void;
}

let worker: Worker | undefined;
let count = 0;
let idle: ReturnType<typeof setTimeout> | undefined;
const waiting = new Map<number, Heard>();

function letGo(error?: Error): void {
    worker?.terminate();
    worker = undefined;
    for (const one of waiting.values()) one.failed(error ?? new Error('The recogniser was let go.'));
    waiting.clear();
}

function send(message: ToRecogniser): void {
    clearTimeout(idle);
    idle = setTimeout(() => waiting.size === 0 && letGo(), LET_GO_AFTER_MS);
    if (!worker) {
        worker = new Worker(new URL('./recogniser.worker.ts', import.meta.url), { type: 'module' });
        worker.onmessage = ({ data }: MessageEvent<FromRecogniser>) => {
            if ('fetched' in data) return waiting.forEach((one) => one.onFetched?.(data.fetched));
            const one = waiting.get(data.id);
            waiting.delete(data.id);
            if ('words' in data) one?.done(data.words);
            else one?.failed(new Error(data.failed));
        };
        worker.onerror = (event) => letGo(new Error(event.message || 'The recogniser did not start.'));
    }
    worker.postMessage(message, message.sound ? [message.sound.buffer] : []);
}

/** Get ready while the person still talks: loading the model takes a moment, and the first time it is fetched. */
export function prepareToRecognise(): void {
    send({ id: ++count });
}

/** The words in what was said (mono, 16 kHz), in whatever language it was. */
export function recognise(sound: Float32Array<ArrayBuffer>, onFetched?: (share: number) => void): Promise<string> {
    return new Promise((done, failed) => {
        const id = ++count;
        waiting.set(id, { done, failed, onFetched });
        send({ id, sound });
    });
}
