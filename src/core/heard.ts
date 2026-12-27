/**
 * What a speaker played last (`past`), followed while a card shows it, without
 * React: the peaks and the bar lines of the last minute, and where now is
 * between two answers.
 */

import { fromBase64 } from './base64';
import type { CoreSession } from './CoreSession';

/** Frames one point is the peak of, as the engine says them. */
export const POINT = 1024;

/** One answer to `past`: all of it, or what came since the last. */
export interface HeardPart {
    rate: number;
    from: number;
    to: number;
    /** The last sound after a rest. */
    phrase: readonly [from: number, to: number] | null;
    /** How many whole bars end at the last line. */
    whole: number;
    lines: readonly number[];
    /** Which point the first peak is. */
    first: number;
    peaks: Uint8Array;
}

/** Read the words after `past <node>`. */
export function parseHeard(words: string): HeardPart | null {
    const said = new Map(words.split(' ').map((word) => {
        const at = word.indexOf('=');
        return [word.slice(0, at), word.slice(at + 1)] as const;
    }));
    const [rate, from, to, whole] = ['rate', 'from', 'to', 'whole'].map((name) => Number(said.get(name) ?? NaN));
    const points = /^(\d+):([A-Za-z0-9+/=]*)$/.exec(said.get('points') ?? '');
    if (!points || ![rate, from, to, whole].every(Number.isFinite)) return null;
    const phrase = /^(\d+)-(\d+)$/.exec(said.get('phrase') ?? '');
    const lines = said.get('lines') ?? '-';
    return {
        rate: rate!,
        from: from!,
        to: to!,
        phrase: phrase ? [Number(phrase[1]), Number(phrase[2])] : null,
        whole: whole!,
        lines: lines === '-' ? [] : lines.split(',').map(Number),
        first: Number(points[1]),
        peaks: fromBase64(points[2]!),
    };
}

/** All that is known of what a speaker played. */
export class Heard {
    rate = 48_000;
    from = 0;
    to = 0;
    phrase: readonly [number, number] | null = null;
    whole = 0;
    lines: number[] = [];
    /** The peak of each point, by its number: 0 to 1. */
    private peaks = new Map<number, number>();
    private at = 0;
    private moves = false;
    /** It played something: until then there is nothing to keep, or to show. */
    sounded = false;

    /** Take an answer in, heard at `now` milliseconds. */
    take(part: HeardPart, now: number): void {
        // Another card, or a speaker that came anew: what was known is of another count.
        if (part.to < this.to || part.rate !== this.rate) {
            this.lines = [];
            this.peaks.clear();
        }
        this.moves = part.to > this.to;
        this.at = now;
        this.rate = part.rate;
        this.from = part.from;
        this.to = part.to;
        this.phrase = part.phrase;
        this.sounded ||= part.phrase !== null || part.peaks.some((peak) => peak > 0);
        this.whole = part.whole;
        this.lines = [...this.lines.filter((line) => line >= part.from && !part.lines.includes(line)), ...part.lines].sort((a, b) => a - b);
        part.peaks.forEach((peak, i) => this.peaks.set(part.first + i, peak / 255));
        const oldest = Math.floor(part.from / POINT);
        for (const point of this.peaks.keys()) {
            if (point >= oldest) break;
            this.peaks.delete(point);
        }
    }

    /** The frame that is played at `now` milliseconds: it goes on between two answers, and stands when the sound does. */
    frameAt(now: number): number {
        return this.to + (this.moves ? Math.min(1.5, Math.max(0, (now - this.at) / 1000)) * this.rate : 0);
    }

    /** The loudest between two frames. */
    peak(from: number, to: number): number {
        let most = 0;
        for (let point = Math.floor(from / POINT); point * POINT < to; point++) most = Math.max(most, this.peaks.get(point) ?? 0);
        return most;
    }

    /** A stretch as `count` peaks. */
    peaksOf(from: number, to: number, count: number): number[] {
        const each = (to - from) / count;
        return Array.from({ length: count }, (_, i) => this.peak(from + i * each, from + (i + 1) * each));
    }

    /** Whether bars go by now: the last line is not much more than a bar old. */
    get inBars(): boolean {
        const [before, last] = this.lines.slice(-2);
        return before !== undefined && last !== undefined && this.to - last < 1.2 * (last - before);
    }
}

/** How often what is new is asked for, in milliseconds. */
const EVERY = 400;

interface Following {
    heard: Heard;
    listeners: Set<() => void>;
    stop: () => void;
}
const followed = new WeakMap<CoreSession, Map<string, Following>>();
/** Kept across off-screen pauses so panning away and back never clears what was already heard. */
const remembered = new WeakMap<CoreSession, Map<string, Heard>>();

/**
 * Follow what a speaker plays while someone looks: `changed` runs at each
 * answer. Two cards that show the same speaker ask once.
 */
export function followHeard(session: CoreSession, speaker: string, changed: () => void): { heard: Heard; stop: () => void } {
    const all = followed.get(session) ?? new Map<string, Following>();
    followed.set(session, all);
    let on = all.get(speaker);
    if (!on) {
        let kept = remembered.get(session);
        if (!kept) remembered.set(session, (kept = new Map()));
        let heard = kept.get(speaker);
        if (!heard) kept.set(speaker, (heard = new Heard()));
        const listeners = new Set<() => void>();
        let timer: ReturnType<typeof setTimeout> | undefined;
        let done = false;
        let known: number | undefined = heard.to > 0 ? heard.to : undefined;
        const ask = async () => {
            // A page nobody sees asks for nothing; the engine remembers.
            const part = document.hidden ? null : await session.past(speaker, known);
            if (done) return;
            if (part) {
                heard.take(part, performance.now());
                known = part.to;
                for (const listener of listeners) listener();
            }
            // One that cannot say it, inside a group or of an engine that is away, is asked now and then.
            timer = setTimeout(() => void ask(), part || document.hidden ? EVERY : 5 * EVERY);
        };
        on = { heard, listeners, stop: () => { done = true; clearTimeout(timer); } };
        all.set(speaker, on);
        void ask();
    }
    const here = on;
    here.listeners.add(changed);
    return {
        heard: here.heard,
        stop: () => {
            here.listeners.delete(changed);
            if (here.listeners.size || all.get(speaker) !== here) return;
            here.stop();
            all.delete(speaker);
        },
    };
}
