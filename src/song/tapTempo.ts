/** The tempo a hand taps: from the fourth tap on it is the song's, and each tap after that makes it truer. */

/** Taps further apart than this, in milliseconds, begin again: 30 beats a minute. */
const APART = 2000;
/** From how many taps on a tempo is meant, and how many of the last ones count. */
const ENOUGH = 4;
const MOST = 16;

let taps: number[] = [];

/** The whole beats a minute of the taps so far, this one at `at` milliseconds among them, or nothing while they are too few. */
export function tapped(at: number): number | undefined {
    const last = taps.at(-1);
    const gap = last === undefined ? 0 : at - last;
    const usual = taps.length > 1 ? (last! - taps[0]!) / (taps.length - 1) : gap;
    // Another tempo, or a beat left out: this tap is the first of a new count.
    if (gap > APART || gap > usual * 1.6 || gap < usual * 0.6) taps = [];
    taps = [...taps, at].slice(-MOST);
    if (taps.length < ENOUGH) return undefined;
    return Math.round((60_000 * (taps.length - 1)) / (at - taps[0]!));
}

/** A tap, at the moment the key went down: the bar shows it and takes the tempo. */
export const tapTempo = (at = performance.now()): void => void window.dispatchEvent(new CustomEvent('openjammer:tap', { detail: tapped(at) }));
