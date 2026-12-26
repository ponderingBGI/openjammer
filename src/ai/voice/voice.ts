/** The page's side of the voice: started when somebody is to be spoken to, and let go when it has long not been used. */

import { logger } from '../../utils/log';
import type { FromVoice, ToVoice } from './voice.worker';

/** It holds some 400 MB while it is there. */
const LET_GO_AFTER_MS = 10 * 60_000;

const log = logger('voice');

type Answer = Exclude<FromVoice, { failed: string }>;

let worker: Worker | undefined;
let count = 0;
let here = false;
let idle: ReturnType<typeof setTimeout> | undefined;
const waiting = new Map<number, { done: (answer: Answer) => void; failed: (error: Error) => void }>();

function letGo(error: Error): void {
    worker?.terminate();
    worker = undefined;
    here = false;
    for (const one of waiting.values()) one.failed(error);
    waiting.clear();
}

function send(message: Omit<ToVoice, 'id'>): Promise<Answer> {
    clearTimeout(idle);
    idle = setTimeout(() => waiting.size === 0 && letGo(new Error('The voice was let go.')), LET_GO_AFTER_MS);
    if (!worker) {
        worker = new Worker(new URL('./voice.worker.ts', import.meta.url), { type: 'module' });
        worker.onmessage = ({ data }: MessageEvent<FromVoice>) => {
            const one = waiting.get(data.id);
            waiting.delete(data.id);
            if ('failed' in data) one?.failed(new Error(data.failed));
            else one?.done(data);
        };
        worker.onerror = (event) => letGo(new Error(event.message || 'The voice did not start.'));
    }
    return new Promise((done, failed) => {
        const id = ++count;
        waiting.set(id, { done, failed });
        worker!.postMessage({ ...message, id } satisfies ToVoice);
    });
}

/** Have the voice here. False when it could not be fetched. */
export const readyVoice = (): Promise<boolean> =>
    send({}).then(
        () => (here = true),
        (error: unknown) => (log.info(`No voice: ${String(error)}`), false),
    );

export interface Spoken {
    sound: Float32Array<ArrayBuffer>;
    rate: number;
}

/** `words` aloud; null while the voice is still on its way here, or when there is none. */
export async function speak(words: string): Promise<Spoken | null> {
    if (!here) return null;
    const answer = await send({ words, language: navigator.language.split('-')[0] }).catch((error: unknown) => void log.info(`Not spoken: ${String(error)}`));
    return answer && 'sound' in answer ? answer : null;
}
