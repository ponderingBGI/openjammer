/**
 * What was sung and is not in the song yet, kept over a reload beside the
 * notes (`inkLeft.ts`). A sound is too large for where those are: it goes into
 * the browser's own database, whole, once it is over.
 */

import { logger } from '../utils/log';
import { shownPhrase, useInk, type Phrase } from './ink';
import { began } from './played';
import { Take } from './soundInk';

const log = logger('ink');
const NAME = 'openjammer-ink';
const STORE = 'sounds';

/** What a phrase is written as: its samples, a list for each side. */
interface Sound extends Pick<Phrase, 'node' | 'on' | 'startTick' | 'along' | 'looped' | 'ticksPerMs' | 'bpm' | 'at'> {
    rate: number;
    lead: number;
    sides: Float32Array[];
}

const answered = <T>(request: IDBRequest<T>): Promise<T> => new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error('the browser kept nothing'));
});

function open(): Promise<IDBDatabase> {
    const request = indexedDB.open(NAME, 1);
    request.onupgradeneeded = () => request.result.createObjectStore(STORE);
    return answered(request);
}

/** A phrase of the project `key` in the lane of `on`. */
const at = (key: string, on: string): string[] => [key, on];

function phraseOf({ rate, lead, sides, ...phrase }: Sound): Omit<Phrase, 'id'> {
    const [first] = sides;
    const samples = new Float32Array((first?.length ?? 0) * sides.length);
    for (const [side, one] of sides.entries()) for (let i = 0; i < one.length; i++) samples[i * sides.length + side] = one[i]!;
    const take = new Take(rate, sides.length, 0, lead);
    take.add(samples);
    take.over = true;
    return { ...phrase, startedAt: performance.now() - take.seconds * 1000, notes: [], take };
}

/** Draw again what was sung in the project `key`; `settle` writes down what its lanes show now, and forgets what they no longer do. */
export function followSounds(key: string): { settle: () => void; leave: () => void } {
    if (typeof indexedDB === 'undefined') return { settle: () => {}, leave: () => {} };
    /** The phrase that is written for each lane. */
    const written = new Map<string, number>();
    let base: IDBDatabase | undefined;
    let gone = false;
    const settle = () => {
        if (!base) return;
        const ink = useInk.getState();
        const lanes = new Set([...written.keys(), ...ink.phrases.flatMap(({ on, take }) => (take ? [on] : []))]);
        for (const lane of lanes) {
            const phrase = shownPhrase(ink, lane);
            // It is still sung, or on its way into the song.
            if (phrase && (phrase.keeping || (phrase.take && !phrase.take.over))) continue;
            if (written.get(lane) === (phrase?.take && phrase.id)) continue;
            const store = base.transaction(STORE, 'readwrite').objectStore(STORE);
            if (phrase?.take) {
                const { node, on, startTick, along, looped, ticksPerMs, bpm, take } = phrase;
                const sound: Sound = { node, on, startTick, along, looped, ticksPerMs, bpm, at: began(phrase), rate: take.rate, lead: take.lead, sides: take.sound() };
                store.put(sound, at(key, lane));
                written.set(lane, phrase.id);
            } else {
                store.delete(at(key, lane));
                written.delete(lane);
            }
        }
    };
    const start = async () => {
        const opened = await open();
        const all = IDBKeyRange.bound([key], [key, []]);
        const store = opened.transaction(STORE).objectStore(STORE);
        const sounds: Sound[] = await answered(store.getAll(all));
        if (gone) return opened.close();
        useInk.getState().bring(sounds.map(phraseOf));
        for (const { on } of sounds) {
            written.set(on, useInk.getState().phrases.find((phrase) => phrase.on === on && phrase.take)!.id);
        }
        base = opened;
        settle();
    };
    start().catch((error: unknown) => log.warn('what was sung is not kept over a reload', { error: error instanceof Error ? error.message : String(error) }));
    return {
        settle,
        leave: () => {
            gone = true;
            // What is being written is written first.
            base?.close();
            base = undefined;
        },
    };
}
