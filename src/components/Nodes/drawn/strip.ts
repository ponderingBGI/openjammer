/**
 * The strip of what a speaker played last (`HeardStrip.tsx`), without React:
 * how much of it is seen, and which stretch a place on it takes. Now is at the
 * right edge, and what is older moves to the left.
 */

import type { Heard } from '../../../core/heard';
import type { HeardWhat } from '../../../core/CoreSession';

/** How many bars can be kept. */
export const BARS = [1, 2, 4, 8] as const;

/** A stretch between two frames: whole bars, or the last phrase with none. */
export interface Stretch {
    from: number;
    to: number;
    bars: number;
}

/** What is asked for to keep a stretch. */
export const wordsOf = ({ bars }: Stretch): HeardWhat => (bars ? { bars } : 'phrase');

/** How many frames the strip spans: eight bars and the one that is played, or as much as shows the last phrase whole. */
export function spanOf(heard: Heard): number {
    if (heard.inBars) return Math.min(60 * heard.rate, 9 * (heard.lines.at(-1)! - heard.lines.at(-2)!));
    const back = heard.phrase ? (heard.to - heard.phrase[0]) / heard.rate : 0;
    return heard.rate * [16, 32, 60].find((seconds) => back < 0.95 * seconds || seconds === 60)!;
}

/** The last `bars` whole bars, or as many as there are of the ones that can be kept; else the last phrase. */
export function lastOf(heard: Heard, bars: number): Stretch | null {
    if (heard.inBars) {
        const most = [...BARS].reverse().find((n) => n <= Math.min(bars, heard.whole));
        const from = most && heard.lines.at(-1 - most);
        if (most && from !== undefined) return { from, to: heard.lines.at(-1)!, bars: most };
    }
    return heard.phrase && { from: heard.phrase[0], to: heard.phrase[1], bars: 0 };
}

/** What a place on the strip takes: the shortest that holds it. */
export function stretchAt(heard: Heard, frame: number): Stretch | null {
    return lastOf(heard, BARS.find((bars) => frame >= (heard.lines.at(-1 - bars) ?? Infinity)) ?? 8);
}

/** The wave between two frames as one closed shape about the middle, `x` a frame's place. Its columns stay on the same frames as time goes on, so it moves and does not shimmer. */
export function wave(heard: Heard, from: number, to: number, column: number, x: (frame: number) => number, height: number): string {
    const first = Math.ceil(Math.max(0, heard.from, from) / column);
    const peaks = Array.from({ length: Math.max(0, Math.floor(to / column) - first) }, (_, i) => heard.peak((first + i) * column, (first + i + 1) * column));
    if (!peaks.length) return '';
    const most = Math.max(0.05, ...peaks);
    const half = height / 2;
    const at = (i: number) => x((first + i + 0.5) * column).toFixed(1);
    const tall = (peak: number) => Math.max(0.5, (peak / most) * (half - 4));
    const above = peaks.map((peak, i) => `${at(i)} ${(half - tall(peak)).toFixed(1)}`);
    const below = peaks.map((peak, i) => `${at(i)} ${(half + tall(peak)).toFixed(1)}`).reverse();
    return `M${above.join('L')}L${below.join('L')}Z`;
}
