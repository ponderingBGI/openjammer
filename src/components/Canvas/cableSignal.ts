/**
 * What travels in a cable, from what the engine measured at the output it
 * comes from. Nothing here is made up: the shape of a sound is its own wave,
 * how far it swings is how loud it was, a note is one bump, a changed value is
 * one ripple, and a cable that carries nothing hangs still.
 *
 * What was measured enters at the source and runs to the other end in
 * {@link TRAVEL} seconds, so a cable also shows which way it goes.
 */

/** What an output said, as `src/core/cableFeed.ts` reads it. */
export type CableReading =
    /** A stream: how loud (0..1 and over), and its wave, -1..1 as parts of that. */
    | { carries: 'sound'; peak: number; wave: readonly number[] }
    /** Events: how many there were so far, and how many keys are down. */
    | { carries: 'notes'; count: number; held: number }
    /** Anything held: a number, or a text, colour or picture as the engine writes it. */
    | { carries: 'value'; value: string };

/** An output that can be followed. */
export interface CableFeed {
    subscribe(listener: (reading: CableReading) => void): () => void;
}

/** Seconds from one end of a cable to the other. Short: what is seen belongs to what is heard. */
export const TRAVEL = 0.22;
/** Seconds a new wave takes over from the one before: about the time between two of them. */
const BLEND = 0.04;
/** Seconds after which a ripple has died down. */
const RING = 0.45;
/** How far a cable swings out, in canvas pixels. */
const WAVE = 16;
const BUMP = 11;
const RIPPLE = 8;
/** Half the width of a note's bump. */
const BUMP_WIDTH = 17;

interface Moment { at: number; size: number }

/** Quiet sounds are seen too: the ear hears level by its ratio, not its number. -20 dB is just under half. */
const loud = (peak: number) => Math.min(1, Math.max(0, peak) ** 0.35);

export class CableSignal {
    /** How loud it was, oldest first, each until the next. */
    private readonly levels: Moment[] = [];
    private wave: readonly number[] = [];
    private waveBefore: readonly number[] = [];
    private waveAt = -Infinity;
    private notes: Moment[] = [];
    private ripples: Moment[] = [];
    private count: number | null = null;
    private held = 0;
    private value: string | null = null;
    private low = Infinity;
    private high = -Infinity;

    /** Take what the output said at `now` (seconds). */
    hear(reading: CableReading, now: number): void {
        if (reading.carries === 'sound') {
            const level = loud(reading.peak);
            if (level > 0) {
                this.waveBefore = this.waveNow(now);
                this.wave = reading.wave;
                this.waveAt = now;
            }
            this.levels.push({ at: now, size: level });
            while (this.levels.length > 2 && this.levels[1]!.at < now - TRAVEL) this.levels.shift();
        } else if (reading.carries === 'notes') {
            // The first is what was before anyone looked, and fewer is a count begun anew.
            const began = this.count === null ? 0 : reading.count - this.count;
            this.count = reading.count;
            this.held = reading.held;
            if (began > 0) this.notes = [...this.notes.filter((note) => now - note.at < TRAVEL * 2), { at: now, size: Math.min(1.5, 0.85 + began * 0.15) }];
        } else {
            const before = this.value;
            this.value = reading.value;
            const number = Number(reading.value);
            this.low = Math.min(this.low, number);
            this.high = Math.max(this.high, number);
            const moved = number - Number(before);
            if (before === null || before === reading.value || moved === 0) return;
            const size = Number.isFinite(moved) ? Math.sign(moved) * Math.sqrt(Math.abs(moved) / (this.high - this.low)) : 1;
            this.ripples = [...this.ripples.filter((ripple) => now - ripple.at < TRAVEL + RING), { at: now, size }];
        }
    }

    /** How much it carries now, 0..1. */
    level(now: number): number {
        let level = this.levelAt(now);
        if (this.held > 0) level = Math.max(level, 0.5);
        for (const note of this.notes) level = Math.max(level, 0.8 * (1 - (now - note.at) / (TRAVEL * 1.6)));
        for (const ripple of this.ripples) level = Math.max(level, 0.6 * Math.abs(ripple.size) * (1 - (now - ripple.at) / (TRAVEL + RING)));
        return level;
    }

    /** How much it carries when nothing on screen may move: no fading. */
    steadyLevel(now: number): number {
        return this.held > 0 ? Math.max(0.5, this.levelAt(now)) : this.levelAt(now);
    }

    /** How far the cable is out of its line at `along` (0..1) of its `length`, in pixels. Up is less. */
    offset(along: number, length: number, now: number): number {
        const then = now - along * TRAVEL;
        let out = 0;
        const level = this.levelAt(then);
        if (level > 0) out += WAVE * level * this.waveAlong(along, now);
        for (const note of this.notes) {
            const width = BUMP_WIDTH / length;
            const place = ((now - note.at) / TRAVEL) * (1 + 2 * width) - width;
            out -= BUMP * note.size * Math.exp(-(((along - place) / width) ** 2));
        }
        for (const ripple of this.ripples) {
            const since = then - ripple.at;
            if (since > 0) out -= RIPPLE * ripple.size * Math.sin(since * 44) * Math.exp(-since / 0.09);
        }
        return out;
    }

    /** Whether the cable is anywhere out of its line. */
    get out(): boolean {
        return this.notes.length > 0 || this.ripples.length > 0 || this.levels.some((level) => level.size > 0);
    }

    /** Let go of what has passed; whether what is drawn will be the same from now on until it hears more. */
    settle(now: number): boolean {
        this.notes = this.notes.filter((note) => now - note.at < TRAVEL * 1.6);
        this.ripples = this.ripples.filter((ripple) => now - ripple.at < TRAVEL + RING);
        const last = this.levels.at(-1);
        const arrived = !last || now - last.at > TRAVEL;
        if (arrived) this.levels.splice(0, this.levels.length - 1);
        return arrived && !this.notes.length && !this.ripples.length;
    }

    private levelAt(then: number): number {
        for (let i = this.levels.length - 1; i >= 0; i--) {
            const from = this.levels[i]!;
            if (from.at > then) continue;
            const to = this.levels[i + 1];
            // Between two that came one after the other it goes from one to the next.
            if (!to || to.at - from.at > 2 * BLEND) return from.size;
            return from.size + ((to.size - from.size) * (then - from.at)) / (to.at - from.at);
        }
        return 0;
    }

    private waveNow(now: number): readonly number[] {
        const part = Math.min(1, (now - this.waveAt) / BLEND);
        if (part >= 1 || !this.waveBefore.length) return this.wave;
        return this.wave.map((point, i) => point * part + (this.waveBefore[i] ?? 0) * (1 - part));
    }

    private waveAlong(along: number, now: number): number {
        const part = Math.min(1, (now - this.waveAt) / BLEND);
        return waveAt(this.wave, along) * part + (part < 1 ? waveAt(this.waveBefore, along) * (1 - part) : 0);
    }
}

/** Asked for every point of every cable that sounds, for each frame. */
function waveAt(wave: readonly number[], along: number): number {
    const place = along * (wave.length - 1);
    const i = Math.floor(place);
    const from = wave[i] ?? 0;
    return from + ((wave[i + 1] ?? from) - from) * (place - i);
}
