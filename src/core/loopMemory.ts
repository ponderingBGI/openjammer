/**
 * What a looper's rows show: how loud each layer was along the loop, as it was
 * heard coming in while the layer was recorded. The engine keeps the sound and
 * does not say its shape, so a layer nobody watched being recorded (after a
 * reload) is known only as a layer.
 */

import { LOOPER_LAYERS } from './liveFaces';

/** How many parts a row has. */
export const PARTS = 96;

/** A layer: how loud each part was (0 to 1), and `NaN` where nothing was recorded. None when nobody saw it. */
export type Loudness = Float32Array | null;

/** What the engine says of a looper. */
export interface LooperNow {
    state: number;
    /** Which layers there are, a bit for each. */
    kept: number;
    /** How far round the loop is, 0 to 1. */
    position: number;
    /** Seconds the loop is long, or the first take so far. */
    seconds: number;
}

/** The numbers of `LOOPER_STATES`. */
export const LOOPING = { empty: 0, waiting: 1, firstTake: 2, playing: 3, layer: 4, stopped: 5, held: 6 } as const;

/** The numbers, from 1, of the layers a `kept` says there are. */
export const layersIn = (kept: number): number[] => Array.from({ length: LOOPER_LAYERS }, (_, i) => i + 1).filter((n) => kept & (1 << (n - 1)));

/** A first take that may be as long as it likes is drawn along this many seconds, then twice as many, and so on. */
const FREE_SECONDS = 8;

/** How many seconds a first take is drawn along: its length, or room for what there is of it. */
export function spanOf(seconds: number, length: number): number {
    if (length > 0) return Math.max(length, seconds);
    let span = FREE_SECONDS;
    while (span < seconds) span *= 2;
    return span;
}

const partAt = (position: number) => Math.min(PARTS - 1, Math.max(0, Math.floor(position * PARTS)));

export class LoopMemory {
    /** What each layer looked like, by its number. One that is taken away is kept: it may come back. */
    readonly layers = new Map<number, Loudness>();
    /** The layer being recorded over the loop. */
    take: Loudness = null;
    /** Counts what changed besides the take, for who draws the layers. */
    version = 0;

    private kept = 0;
    private heard: { at: number; level: number }[] = [];
    private last = -1;

    /** Take in what is so now. `level` is how loud the sound coming in is. */
    see(now: LooperNow, level: number): void {
        if (now.state === LOOPING.firstTake) {
            this.kept = 0;
            if (this.layers.size) {
                this.layers.clear();
                this.version++;
            }
            const before = this.heard.at(-1);
            // It began again: nothing had been played yet.
            if (before && now.seconds < before.at) this.heard = [];
            if (!before || now.seconds !== before.at) this.heard.push({ at: now.seconds, level });
            else before.level = Math.max(before.level, level);
            return;
        }
        if (now.kept !== this.kept) {
            const added = layersIn(now.kept & ~this.kept);
            // One was seen being recorded; one that comes back looks as it did.
            const recorded = this.kept === 0 && this.heard.length > 1 ? this.along(now.seconds) : this.take;
            for (const n of added) if (recorded && added.length === 1) this.layers.set(n, recorded);
            else if (!this.layers.has(n)) this.layers.set(n, null);
            this.kept = now.kept;
            this.version++;
            this.take = null;
            this.last = -1;
        }
        this.heard = [];
        if (now.state !== LOOPING.layer) {
            this.take = null;
            this.last = -1;
            return;
        }
        const part = partAt(now.position);
        this.take ??= new Float32Array(PARTS).fill(Number.NaN);
        // The parts gone past since the last look, over the end too.
        const from = this.last < 0 ? part : this.last;
        const passed = (part - from + PARTS) % PARTS;
        // Never a jump back: that is the loop said late, not nearly once round.
        if (passed < PARTS / 2) for (let i = 0; i <= passed; i++) {
            const at = (from + i) % PARTS;
            const was = this.take[at]!;
            this.take[at] = i === 0 && !Number.isNaN(was) ? Math.max(was, level) : level;
        }
        this.last = part;
    }

    /** The first take so far, along `span` seconds; `NaN` where it has not got to. */
    along(span: number): Float32Array {
        const parts = new Float32Array(PARTS).fill(Number.NaN);
        const end = this.heard.at(-1)?.at ?? 0;
        if (span <= 0) return parts;
        let next = 0;
        for (let i = 0; i < PARTS && (i / PARTS) * span < end; i++) {
            const until = ((i + 1) / PARTS) * span;
            let level = this.heard[Math.max(0, next - 1)]?.level ?? 0;
            while (next < this.heard.length && this.heard[next]!.at <= until) level = Math.max(level, this.heard[next++]!.level);
            parts[i] = level;
        }
        return parts;
    }
}

/** A quiet part is still a mark this high, of 1. */
const LEAST = 0.05;

/**
 * A layer as strokes, one for each part, standing on both sides of the middle
 * of a box {@link PARTS} wide and 2 high. One nobody saw is even all along.
 */
export function barsPath(loudness: Loudness): string {
    const bars: string[] = [];
    for (let i = 0; i < PARTS; i++) {
        const loud = loudness ? loudness[i]! : 0.3;
        if (Number.isNaN(loud)) continue;
        const high = Math.max(LEAST, Math.min(1, loud) * 0.92).toFixed(3);
        bars.push(`M${i + 0.5} ${(1 - Number(high)).toFixed(3)}V${(1 + Number(high)).toFixed(3)}`);
    }
    return bars.join('');
}
