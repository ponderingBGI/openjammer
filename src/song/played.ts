/**
 * Everything that was played or sung in a project, whatever became of it:
 * dropped, wiped, played over or in the song. Nothing is asked and nothing is
 * lost. It is in a line under the steps of the project (`PlayedLine.tsx`), and
 * each of them can be had back.
 *
 * It is in the browser's own database: the notes for good, and of the sounds
 * that are not in the song the latest, as many as there is room for.
 */

import { create } from 'zustand';
import { useArrangementStore } from '../store/arrangementStore';
import { graphToday } from '../steps/look';
import { logger } from '../utils/log';
import { laneOf } from './beginSong';
import { notesUntil, PHRASE_GAP_MS, phraseEnd, useInk, type InkNote, type Phrase } from './ink';
import { Take } from './soundInk';

const log = logger('played');
const NAME = 'openjammer-played';
const [TAKES, SOUNDS] = ['takes', 'sounds'];
/** Written once nothing was played for so long, and in between where somebody plays on and on. */
const REST_MS = 1200;
const AT_MOST_MS = 10_000;
/** Tried again after so long where it could not be written, as when the disk is full. */
const AGAIN_MS = 30_000;
/** So much sound that is not in the song is kept for a project: three quarters of an hour of one microphone. */
const SAMPLES_KEPT = 48_000 * 60 * 45;
/** How many heights the picture of a sound has. */
const PEAKS = 48;

/** One take, without its sound. */
export interface Played extends Pick<Phrase, 'node' | 'on' | 'startTick' | 'ticksPerMs' | 'strips' | 'pace' | 'bpm'> {
    /** When it was begun. From one keyboard only one is played on an instrument at a time, so the three name it. */
    at: number;
    /** What it was played on, as it was called then. */
    name: string;
    ms: number;
    notes: InkNote[];
    /** What of it is in the song, or was. */
    kept?: boolean;
    sound?: { rate: number; lead: number; samples: number; peaks: number[] };
}

export const usePlayed = create<{ takes: readonly Played[]; bring: (take: Played) => Promise<boolean> }>(() => ({ takes: [], bring: async () => false }));

const answered = <T>(request: IDBRequest<T>): Promise<T> => new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error('the browser kept nothing'));
});

function open(): Promise<IDBDatabase> {
    const request = indexedDB.open(NAME, 1);
    request.onupgradeneeded = () => { for (const store of [TAKES, SOUNDS]) request.result.createObjectStore(store); };
    return answered(request);
}

function peaksOf(sides: readonly Float32Array[]): number[] {
    const [first = new Float32Array()] = sides;
    return Array.from({ length: PEAKS }, (_, i) => {
        let most = 0;
        const [from, to] = [Math.floor((i * first.length) / PEAKS), Math.floor(((i + 1) * first.length) / PEAKS)];
        for (const side of sides) for (let at = from; at < to; at++) most = Math.max(most, Math.abs(side[at]!));
        return Math.round(most * 1000) / 1000;
    });
}

type Name = Pick<Played, 'at' | 'on' | 'node'>;
const same = (a: Name) => (b: Name): boolean => a.at === b.at && a.on === b.on && a.node === b.node;
/** What it is kept as, and what it was kept as before two keyboards could play one instrument. */
const keysOf = (key: string, { at, on, node }: Name) => [[key, at, on, node], [key, at, on]] as const;

const nameOf = (on: string): string => {
    const lane = laneOf(on);
    const { tracks = [] } = useArrangementStore.getState().arrangement ?? {};
    return (typeof lane === 'object' ? lane.name : tracks.find((track) => (track.id ?? track.ref) === lane)?.name) || String(graphToday().nodes.get(on)?.data.name ?? on);
};

/** When a phrase was begun, by the clock on the wall. */
export const began = ({ at, startedAt }: Pick<Phrase, 'at' | 'startedAt'>): number => at ?? Math.round(performance.timeOrigin + startedAt);

/** A phrase that is over, as it is written. */
function takeOf(phrase: Phrase, at: number): Played {
    const { node, on, startTick, ticksPerMs, strips, pace, bpm, take } = phrase;
    return {
        at, node, on, startTick, ticksPerMs, strips, pace, bpm, name: nameOf(on), notes: notesUntil(phrase, performance.now()), kept: phrase.kept,
        ms: take ? take.seconds * 1000 : phraseEnd(phrase, performance.now()) - phrase.startedAt,
        ...(take && { sound: { rate: take.rate, lead: take.lead, samples: take.frames * take.channels, peaks: peaksOf(take.sound()) } }),
    };
}

/** Those of the sounds that there is no room for any more, the oldest first. */
export function tooMany(takes: readonly Played[], room = SAMPLES_KEPT): Played[] {
    let samples = 0;
    return [...takes].reverse().filter(({ sound, kept }) => sound && !kept && (samples += sound.samples) > room);
}

/** What a phrase was written as, and whether that was all of its sound. */
type Known = Pick<Phrase, 'kept' | 'notes'> & { whole: boolean };

/** Write down all that is played in the project `key` from now on. Returns what ends it. */
export function followPlayed(key: string): () => void {
    if (typeof indexedDB === 'undefined') return () => {};
    /** The phrases that are written, by their number, and as what. Not the phrases themselves: they hold their sound. */
    const written = new Map<number, Known>();
    let notBefore = 0;
    let base: IDBDatabase | undefined;
    let gone = false;
    let waits: ReturnType<typeof setTimeout> | undefined;
    /** Since when something was played that nobody looked at yet. */
    let since: number | undefined;
    const failed = (error: unknown) => log.warn('what is played is not written down', { error: error instanceof Error ? error.message : String(error) });

    const settle = (last = false) => {
        clearTimeout(waits);
        waits = since = undefined;
        if (!base) return;
        const now = performance.now();
        if (now < notBefore && !last) { waits = setTimeout(settle, notBefore - now); return; }
        const { phrases, aside } = useInk.getState();
        const more: Played[] = [];
        const sounds: (Name & { sides: Float32Array[] })[] = [];
        /** What these were written as before. */
        const were = new Map<number, Known | undefined>();
        for (const phrase of [...phrases, ...aside]) {
            if (phrase.keeping) continue;
            const known = written.get(phrase.id);
            if (known) {
                // It went into the song or out of it, or stands on another beat now.
                if (known.kept === phrase.kept && known.notes === phrase.notes && (known.whole || !phrase.take?.over)) continue;
            } else {
                const over = phrase.take ? phrase.take.over : phrase.kept || phrase.wiped || phrase.over || now - phraseEnd(phrase, now) >= PHRASE_GAP_MS;
                // The page goes: what is still played is written as far as it is.
                if (!over && !last) { waits ??= setTimeout(settle, REST_MS); continue; }
                if (!phrase.take && !phrase.notes.length) continue;
            }
            const whole = !phrase.take || phrase.take.over;
            written.set(phrase.id, { kept: phrase.kept, notes: phrase.notes, whole });
            const at = began(phrase);
            const { on, node } = phrase;
            const before = usePlayed.getState().takes.find(same({ at, on, node }));
            // Had back, or left in its lane by the page before: it is written already.
            if (!known && before) continue;
            were.set(phrase.id, known);
            const take = takeOf(phrase, at);
            more.push(before ? { ...take, name: before.name, kept: before.kept || take.kept } : take);
            if (phrase.take && (!before || known?.whole === false)) sounds.push({ at, on, node, sides: phrase.take.sound() });
        }
        if (!more.length) return;
        const withThem = () => [...usePlayed.getState().takes.filter((one) => !more.some(same(one))), ...more].sort((a, b) => a.at - b.at);
        const out = tooMany(withThem());
        const not = (error: unknown) => {
            failed(error);
            notBefore = performance.now() + AGAIN_MS;
            for (const [id, was] of were) if (was) written.set(id, was); else written.delete(id);
            if (!gone) waits ??= setTimeout(settle, AGAIN_MS);
        };
        try {
            const writes = base.transaction([TAKES, SOUNDS], 'readwrite');
            writes.onabort = () => not(writes.error);
            // It is there to be had back once it is written, and not before.
            writes.oncomplete = () => { if (!gone) usePlayed.setState({ takes: withThem().filter((one) => !out.some(same(one))) }); };
            for (const take of more) {
                const [is, was] = keysOf(key, take);
                writes.objectStore(TAKES).delete([...was]);
                writes.objectStore(TAKES).put(take, [...is]);
            }
            for (const { sides, ...name } of sounds) writes.objectStore(SOUNDS).put(sides, [...keysOf(key, name)[0]]);
            for (const one of out) for (const store of [TAKES, SOUNDS]) for (const at of keysOf(key, one)) writes.objectStore(store).delete([...at]);
        } catch (error) {
            not(error);
        }
    };

    /** Have one back: in its lane, not in the song yet, from the playhead on. */
    const bring = async (played: Played): Promise<boolean> => {
        if (!base) return false;
        const { at, node, on, ticksPerMs, strips, pace, bpm, notes, sound, ms } = played;
        const startTick = Math.round(useArrangementStore.getState().playheadTick);
        const phrase: Omit<Phrase, 'id'> = { node, on, at, startTick, ...(pace && { room: startTick }), along: false, startedAt: performance.now() - ms - PHRASE_GAP_MS, ticksPerMs, strips, pace, bpm, notes, over: true };
        if (sound) {
            const kept = base.transaction(SOUNDS).objectStore(SOUNDS);
            const [is, was] = await Promise.all(keysOf(key, played).map((at) => answered<Float32Array[] | undefined>(kept.get([...at]))));
            const sides = is ?? was;
            // Another project may be open by now.
            if (gone || !sides?.[0]) return false;
            const samples = new Float32Array(sides[0].length * sides.length);
            for (const [side, one] of sides.entries()) for (let i = 0; i < one.length; i++) samples[i * sides.length + side] = one[i]!;
            phrase.take = new Take(sound.rate, sides.length, 0, sound.lead);
            phrase.take.add(samples);
            phrase.take.over = true;
        }
        useInk.getState().again(phrase);
        return true;
    };

    const start = async () => {
        const opened = await open();
        const takes = await answered<Played[]>(opened.transaction(TAKES).objectStore(TAKES).getAll(IDBKeyRange.bound([key], [key, []])));
        if (gone) return opened.close();
        base = opened;
        usePlayed.setState({ takes, bring });
        settle();
    };
    start().catch(failed);

    const unfollow = useInk.subscribe((state, before) => {
        if (state.phrases === before.phrases && state.aside === before.aside) return;
        clearTimeout(waits);
        const now = performance.now();
        since ??= now;
        waits = setTimeout(settle, Math.max(0, Math.min(REST_MS, since + AT_MOST_MS - now)));
    });
    const leave = () => settle(true);
    window.addEventListener('pagehide', leave);
    return () => {
        gone = true;
        unfollow();
        window.removeEventListener('pagehide', leave);
        leave();
        clearTimeout(waits);
        base?.close();
        base = undefined;
        usePlayed.setState({ takes: [], bring: async () => false });
    };
}
