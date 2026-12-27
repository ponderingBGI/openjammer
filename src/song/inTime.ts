/**
 * What is played goes onto the beat as it is kept, where somebody wants that:
 * a stroke that is a little off is put where it was meant, on the nearest
 * sixteenth, or eighth of a triplet where the whole phrase is in those. One
 * that is clearly between two of them stays as it was played. Strokes in quick
 * succession, a roll, a slide, a chord that is not quite together, go there as
 * one, with the time between them as it was. Off at first: it changes what a hand did.
 */

import { create } from 'zustand';
import type { InkNote, Phrase } from './ink';

const KEPT = 'openjammer.in-time';
/** Further from its place than this, of the way to the next, a stroke is meant to be there. */
const MEANT = 0.36;
/** Closer together than this, of the way to the next, strokes are one run. */
const QUICK = 0.5;
/** Triplets are taken only where they fit this much better. */
const CLEARLY = 0.6;

const readKept = (): boolean => {
    try {
        return typeof localStorage !== 'undefined' && localStorage.getItem(KEPT) === 'on';
    } catch {
        return false;
    }
};

export const useInTime = create<{ on: boolean }>(() => ({ on: readKept() }));

export function setInTime(on: boolean): void {
    try {
        if (typeof localStorage !== 'undefined') localStorage.setItem(KEPT, on ? 'on' : 'off');
    } catch {
        // Ignore unavailable storage in headless/private contexts.
    }
    useInTime.setState({ on });
}

/** How far the strokes are from the cells of a grid, on average, in ticks. */
const off = (ticks: readonly number[], cell: number) => ticks.reduce((sum, tick) => sum + Math.abs(tick - Math.round(tick / cell) * cell), 0) / Math.max(1, ticks.length);

/** The notes on the beat, each as long as it was; `at` is where in the song their first tick is. */
export function onTheBeat(notes: readonly InkNote[], at: number, ppq: number): InkNote[] {
    const ticks = notes.map(({ tick }) => at + tick);
    const [straight, triplet] = [ppq / 4, ppq / 3];
    // Each is asked by its own size: any stroke is near to one of many cells.
    const cell = notes.length > 2 && off(ticks, triplet) / triplet < (off(ticks, straight) / straight) * CLEARLY ? triplet : straight;
    const runs: number[][] = [];
    for (const i of ticks.map((_, i) => i).sort((a, b) => ticks[a]! - ticks[b]!)) {
        const run = runs.at(-1);
        if (run && ticks[i]! - ticks[run.at(-1)!]! < cell * QUICK) run.push(i);
        else runs.push([i]);
    }
    const moves = new Map<number, number>();
    for (const run of runs) {
        // The one of them that is nearest to its place is the one that was meant there.
        const by = run.map((i) => Math.round(ticks[i]! / cell) * cell - ticks[i]!).reduce((least, one) => (Math.abs(one) < Math.abs(least) ? one : least));
        if (Math.abs(by) <= cell * MEANT) for (const i of run) moves.set(i, by);
    }
    return notes.map((note, i) => (moves.get(i) ? { ...note, tick: Math.round(note.tick + moves.get(i)!) } : note));
}

/** A phrase as it goes into the song. */
export function asKept(phrase: Phrase, ppq: number): Phrase {
    if (!useInTime.getState().on || phrase.take || !phrase.notes.length) return phrase;
    // Played while the song stood, its first note is on the beat, wherever that was.
    return { ...phrase, notes: onTheBeat(phrase.notes, phrase.along || phrase.inside ? phrase.startTick : 0, ppq) };
}
