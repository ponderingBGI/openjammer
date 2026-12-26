/**
 * What is played goes onto the beat as it is kept, where somebody wants that:
 * a stroke that is a little off is put where it was meant, on the nearest
 * sixteenth, or eighth of a triplet where the whole phrase is in those. One
 * that is clearly between two of them, a roll, a slide, a grace note, stays as
 * it was played. Off at first: it changes what a hand did.
 */

import { create } from 'zustand';
import type { InkNote, Phrase } from './ink';

const KEPT = 'openjammer.in-time';
/** Further from its place than this, of the way to the next, a stroke is meant to be there. */
const MEANT = 0.36;
/** Triplets are taken only where they fit this much better. */
const CLEARLY = 0.6;

export const useInTime = create<{ on: boolean }>(() => ({ on: localStorage.getItem(KEPT) === 'on' }));

export function setInTime(on: boolean): void {
    localStorage.setItem(KEPT, on ? 'on' : 'off');
    useInTime.setState({ on });
}

/** How far the strokes are from the cells of a grid, on average, in ticks. */
const off = (ticks: readonly number[], cell: number) => ticks.reduce((sum, tick) => sum + Math.abs(tick - Math.round(tick / cell) * cell), 0) / Math.max(1, ticks.length);

/** The notes on the beat, each as long as it was; `at` is where in the song their first tick is. */
export function onTheBeat(notes: readonly InkNote[], at: number, ppq: number): InkNote[] {
    const ticks = notes.map(({ tick }) => at + tick);
    const [straight, triplet] = [ppq / 4, ppq / 3];
    // Each is asked by its own size: any stroke is near to one of many cells.
    const cell = notes.length > 3 && off(ticks, triplet) / triplet < (off(ticks, straight) / straight) * CLEARLY ? triplet : straight;
    return notes.map((note, i) => {
        const to = Math.round(ticks[i]! / cell) * cell;
        return Math.abs(to - ticks[i]!) <= cell * MEANT ? { ...note, tick: Math.round(to - at) } : note;
    });
}

/** A phrase as it goes into the song. */
export function asKept(phrase: Phrase, ppq: number): Phrase {
    if (!useInTime.getState().on || phrase.take || !phrase.notes.length) return phrase;
    // Played while the song stood, its first note is on the beat, wherever that was.
    return { ...phrase, notes: onTheBeat(phrase.notes, phrase.along || phrase.inside ? phrase.startTick : 0, ppq) };
}
