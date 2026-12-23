/**
 * The pads of a sampler (`SamplePads.tsx`), without React: where each lies, the wave
 * drawn on it, and how it moves when it is hit.
 */

import { stepSpring } from '../../../motion/spring';

export const PADS_WIDTH = 248;
const GAP = 8;
const ROW = 74;

export interface Pad {
    x: number;
    y: number;
    width: number;
    height: number;
}

/** Up to four side by side: four are two and two, and the first lies top left. */
export function padsLaid(count: number): { pads: readonly Pad[]; height: number } {
    const columns = count < 4 ? count : Math.ceil(count / 2);
    const width = (PADS_WIDTH - GAP * (columns - 1)) / columns;
    const pads = Array.from({ length: count }, (_, i) => ({ x: (i % columns) * (width + GAP), y: Math.floor(i / columns) * (ROW + GAP), width, height: ROW }));
    return { pads, height: Math.ceil(count / columns) * (ROW + GAP) - GAP };
}

/** Which pad a place is on, and how hard it is hit there: hardest in the middle. */
export function padAt(pads: readonly Pad[], x: number, y: number): { pad: number; velocity: number } | null {
    const pad = pads.findIndex((one) => x >= one.x && x <= one.x + one.width && y >= one.y && y <= one.y + one.height);
    if (pad < 0) return null;
    const { x: left, y: top, width, height } = pads[pad]!;
    const out = Math.max(Math.abs((x - left) / width - 0.5), Math.abs((y - top) / height - 0.5)) * 2;
    return { pad, velocity: Number((1 - 0.4 * out ** 2).toFixed(3)) };
}

/** A wave as one closed shape about the middle of its pad: as loud as it can be drawn, so a soft sound has a shape too. `inset` and `air` are kept free at its sides and above it. */
export function wavePath(peaks: readonly number[], { x, y, width, height }: Pad, inset = 9, air = 14): string {
    if (!peaks.length) return '';
    const tall = height / 2 - air;
    const most = Math.max(...peaks, 0.001);
    const step = (width - 2 * inset) / Math.max(1, peaks.length - 1);
    const points = peaks.map((peak, i) => [x + inset + i * step, Math.max(0.6, (peak / most) * tall)] as const);
    const middle = y + height / 2;
    const side = (sign: 1 | -1) => (sign < 0 ? points : [...points].reverse()).map(([px, h]) => `${px.toFixed(1)} ${(middle + sign * h).toFixed(1)}`).join('L');
    return `M${side(-1)}L${side(1)}Z`;
}

/** A pad as it moves. */
interface Moving {
    /** How far it is pushed in. */
    push: number;
    /** How lit it is, 0 to 1. */
    lit: number;
    /** How much of its sound has been heard, 0 to 1; 1 is none to come. */
    heard: number;
}

/** A short sound is seen this long all the same, in seconds. */
const SEEN = 0.18;

export class PadsMotion {
    readonly pads: Moving[] = Array.from({ length: 8 }, () => ({ push: 0, lit: 0, heard: 1 }));
    private readonly speed = this.pads.map(() => 0);
    private readonly seconds = this.pads.map(() => SEEN);

    /** Hit a pad whose sound takes `seconds`. */
    hit(pad: number, velocity: number, seconds: number): void {
        const now = this.pads[pad];
        if (!now) return;
        now.lit = Math.max(now.lit, 0.35 + 0.65 * velocity);
        now.heard = 0;
        this.seconds[pad] = Math.max(SEEN, seconds);
        this.speed[pad] = this.speed[pad]! + 2.6 * velocity;
    }

    /** Go on by `seconds`. Whether anything still moves. */
    step(seconds: number): boolean {
        let moving = false;
        this.pads.forEach((now, pad) => {
            if (!now.push && !this.speed[pad] && now.heard === 1) return;
            [now.push, this.speed[pad]] = stepSpring(now.push, this.speed[pad]!, seconds, 0.17, 0.42);
            now.heard = Math.min(1, now.heard + seconds / this.seconds[pad]!);
            // Bright at the hit, and lit until the sound has ended.
            now.lit = now.heard === 1 ? 0 : Math.max(0.25 * (1 - now.heard), now.lit * Math.exp(-seconds * 7));
            if (now.heard === 1 && Math.abs(now.push) < 0.002 && Math.abs(this.speed[pad]!) < 0.02) now.push = this.speed[pad] = 0;
            else moving = true;
        });
        return moving;
    }
}
