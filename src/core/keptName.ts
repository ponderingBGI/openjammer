/**
 * What a sound kept from a speaker is called, on the shelf, on its card and in
 * the patch: `4 bars 128` for bars, with their tempo, and `Phrase`; the next
 * ones are `4 bars 128-2` and `Phrase 2`. The one place that makes the name. The engine says only what
 * was kept (`4-bars`, `phrase`).
 */

import { useCoreTransport } from './coreTransport';

/** The tempo of so many bars that are `seconds` long, in beats a minute: the transport's, where that is what they were played at. */
export function tempoOfBars(bars: number, seconds: number): number {
    const { status } = useCoreTransport.getState();
    const now = status?.bpm ?? 120;
    const beats = bars * (status?.meter[0] ?? 4);
    const played = (beats * 60) / seconds;
    return Math.abs(played - now) < 0.1 ? now : played;
}

/** How many bars a sound holds that was kept as bars, by its name in the patch; 0 for any other. */
export const keptBars = (name: string): number => Number(/^(\d+)_bars?_\d+(?:-\d+)?\.wav$/.exec(name)?.[1] ?? 0);

/** The name of what the engine kept as `file`, one that is not among the `taken`. */
export function keptName(file: string, seconds: number, taken: ReadonlySet<string>): string {
    const what = file.replace(/\.wav$/, '').replaceAll('-', ' ');
    const bars = Number(/^(\d+) bar/.exec(what)?.[1] ?? 0);
    const name = bars ? `${what} ${Math.round(tempoOfBars(bars, seconds))}` : what.charAt(0).toUpperCase() + what.slice(1);
    let free = name;
    // A tempo is a number too: the one that counts is set apart from it.
    for (let n = 2; taken.has(free); n++) free = `${name}${bars ? '-' : ' '}${n}`;
    return free;
}
