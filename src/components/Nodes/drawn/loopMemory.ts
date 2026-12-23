/**
 * What a looper's rings show: how loud the sound was round each layer, as it
 * was heard coming in while the layer was recorded. The engine keeps the sound
 * and does not say its shape, so a layer nobody watched being recorded (after a
 * reload) is known only as a layer.
 */

/** How many parts a ring has. */
export const PARTS = 120;

/** A layer: how loud each part was (0 to 1), and `NaN` where nothing was recorded. None when nobody saw it. */
export type Loudness = Float32Array | null;

/** What the engine says of a looper. */
export interface LooperNow {
    state: number;
    layers: number;
    /** How far round the loop is, 0 to 1. */
    position: number;
    /** Seconds the loop is long, or the first take so far. */
    seconds: number;
}

const FIRST_TAKE = 2;
const LAYER = 4;

const partAt = (position: number) => Math.min(PARTS - 1, Math.max(0, Math.floor(position * PARTS)));

export class LoopMemory {
    /** The layers there are, oldest first. */
    readonly layers: Loudness[] = [];
    /** The take being recorded; a first take has no length yet, so what there is of it goes all the way round. */
    take: Loudness = null;
    /** Counts what changed besides the take, for who draws the layers. */
    version = 0;

    private heard: { at: number; level: number }[] = [];
    private last = -1;

    /** Take in what is so now. `level` is how loud the sound coming in is. */
    see(now: LooperNow, level: number): void {
        if (now.state === FIRST_TAKE && now.layers === 0) {
            if (this.layers.length) this.keep(0);
            const before = this.heard.at(-1);
            // Another first take, begun before anybody saw the one before go.
            if (before && now.seconds < before.at) this.heard = [];
            if (!before || now.seconds !== before.at) this.heard.push({ at: now.seconds, level });
            else before.level = Math.max(before.level, level);
            this.take = this.around(now.seconds);
            return;
        }
        if (now.layers < this.layers.length) this.keep(now.layers);
        if (now.layers > this.layers.length) {
            const first = this.layers.length === 0 && this.heard.length > 1 ? this.around(now.seconds) : null;
            const recorded = first ?? this.take;
            // One was seen being recorded; more than one at once nobody saw.
            while (this.layers.length < now.layers) this.layers.push(this.layers.length === now.layers - 1 ? recorded : null);
            this.version++;
            this.take = null;
            this.last = -1;
        }
        this.heard = [];
        if (now.state !== LAYER) {
            this.take = null;
            this.last = -1;
            return;
        }
        const part = partAt(now.position);
        this.take ??= new Float32Array(PARTS).fill(Number.NaN);
        // The parts gone past since the last look, round the end too.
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

    private keep(count: number): void {
        this.layers.length = count;
        this.version++;
    }

    private around(seconds: number): Float32Array {
        const parts = new Float32Array(PARTS);
        if (seconds <= 0) return parts;
        let next = 0;
        for (let i = 0; i < PARTS; i++) {
            const until = ((i + 1) / PARTS) * seconds;
            let level = this.heard[Math.max(0, next - 1)]?.level ?? 0;
            while (next < this.heard.length && this.heard[next]!.at <= until) level = Math.max(level, this.heard[next++]!.level);
            parts[i] = level;
        }
        return parts;
    }
}

/** A place on a circle; 0 is the top, and it goes with the clock. */
const place = (radius: number, turn: number) => `${(radius * Math.sin(turn * 2 * Math.PI)).toFixed(2)} ${(-radius * Math.cos(turn * 2 * Math.PI)).toFixed(2)}`;

/** The outline of a layer: a band round `radius`, as thick as it was loud, `half` at most each way. */
export function bandPath(loudness: Loudness, radius: number, half: number): string {
    const thin = half * 0.16;
    const width = (part: number) => thin + (half - thin) * Math.min(1, Math.max(0, loudness![part]!));
    if (!loudness) {
        const even = half * 0.45;
        return `${circle(radius + even)} ${circle(radius - even)}`;
    }
    const bands: string[] = [];
    for (let start = 0; start < PARTS;) {
        if (Number.isNaN(loudness[start]!)) { start++; continue; }
        let end = start;
        while (end < PARTS && !Number.isNaN(loudness[end]!)) end++;
        const whole = start === 0 && end === PARTS;
        const out: string[] = [];
        const back: string[] = [];
        // At the seam the end runs into the beginning.
        for (let i = start; i <= end; i++) {
            const turn = i / PARTS;
            const wide = width(i < end ? i : whole ? 0 : end - 1);
            out.push(place(radius + wide, turn));
            back.unshift(place(radius - wide, turn));
        }
        bands.push(whole ? `M${out.join('L')}Z M${back.join('L')}Z` : `M${[...out, ...back].join('L')}Z`);
        start = end;
    }
    return bands.join(' ');
}

const circle = (radius: number) => `M0 ${-radius}A${radius} ${radius} 0 1 1 0 ${radius}A${radius} ${radius} 0 1 1 0 ${-radius}Z`;
