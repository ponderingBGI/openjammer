/**
 * A part that a hand played, or that was made loose, as it is meant: every
 * note on its beat, chords struck together, and how hard as it mostly is at
 * that place of the bar. An agent reads notes so, for a tune that lies a few
 * milliseconds beside the beat everywhere cannot be read at all. Only what is
 * read is straight: the notes in the song stay as they were played.
 */

import { swung, unswung } from '../../song/feel';
import { barStart, type Timebase } from '../../song/time';
import { PLAIN } from './barLines';

/** A note as it is heard in the song. */
export interface HeardNote {
    tick: number;
    end: number;
    key: number;
    vel: number;
}

export interface Straight {
    notes: HeardNote[];
    /** How far a note is from its beat, in ticks, but for a few. */
    off: number;
    /** What of it swings: every second step of so many quarters, as `bars … swing` has it. */
    swing?: { share: number; step: number };
}

/** So many places between the beats that no notation has may be written: swing has two or three, and a hand each time another. */
const PLACES = 3;
/** And so many ways to be as hard: past them it is a hand that is uneven. */
const WAYS = 7;
/** Parts of a quarter that notes are written on: these alone, and where one lies between them, the finer ones. */
const STEPS = [1, 2, 3, 4, 6, 8] as const;
const FINE = [8, 6] as const;
/** What is as hard as that, more or less, is as hard. */
const EVEN = 15;

const mean = (row: readonly number[]) => row.reduce((sum, value) => sum + value, 0) / row.length;
const nearest = (tick: number, step: number) => Math.round(tick / step) * step;
const away = (tick: number, step: number) => Math.abs(tick - nearest(tick, step));
/** A length or a place as somebody writes it, give or take a tick: in parts of a quarter. */
const asWritten = (ticks: number, ppq: number): number | undefined => [24, 16, 20].map((part) => nearest(ticks, ppq / part)).find((one) => Math.abs(one - ticks) <= 1);

/** The notes of a track as they are meant, or null when they are written so already. */
export function straightened(tb: Timebase, notes: readonly HeardNote[], drums: boolean): Straight | null {
    if (!notes.length) return null;
    const { ppq } = tb;
    const between = new Set<number>();
    // Each drum has a beat of its own: the hats may swing over a straight kick.
    const voices = new Map<number, HeardNote[]>();
    for (const note of notes) {
        const at = note.tick - barStart(tb, note.tick);
        if (asWritten(at, ppq) === undefined) between.add(at % ppq);
        const key = drums ? note.key : 0;
        let list = voices.get(key);
        if (!list) {
            list = [];
            voices.set(key, list);
        }
        list.push(note);
    }
    const uneven = (voice: readonly HeardNote[]) => {
        const vels = new Set<number>();
        for (const { vel } of voice) {
            vels.add(vel);
            if (vels.size > WAYS) return true;
        }
        return false;
    };
    if (between.size <= PLACES && ![...voices.values()].some(uneven)) return null;
    const offs: number[] = [];
    let swing: Straight['swing'];
    const written: HeardNote[] = [];
    const straight = [...voices.values()].flatMap((all) => {
        const { exact, voice } = apart(tb, all);
        written.push(...exact);
        if (!voice.length) return [];
        const places = voice.map(({ tick }) => tick - barStart(tb, tick));
        const swings = swingOf(places, ppq);
        if (swings) swing = { share: swings.share, step: swings.step / ppq };
        const even = (at: number) => (swings ? unswung(at, swings.step, swings.share) : at);
        const evened = places.map(even);
        const step = STEPS.map((part) => ppq / part).reduce((best, one) => (mean(evened.map((at) => away(at, one))) / one < mean(evened.map((at) => away(at, best))) / best ? one : best));
        const wide = Math.max(ppq / 32, 4 * [...evened].map((at) => away(at, step)).sort((a, b) => a - b)[Math.floor(evened.length / 2)]!);
        const meant = (at: number) => (away(at, step) <= wide ? nearest(at, step) : FINE.map((part) => nearest(at, ppq / part)).reduce((best, one) => (Math.abs(one - at) < Math.abs(best - at) ? one : best)));
        return voice.map((note, i) => {
            const line = note.tick - places[i]!;
            const at = meant(evened[i]!);
            offs.push(Math.abs(places[i]! - (swings ? swung(at, swings.step, swings.share) : at)));
            const long = asWritten(note.end - note.tick, ppq);
            const until = even(note.end - line);
            const end = long === undefined || (swings && away(until, step) <= wide) ? meant(until) : at + long;
            return { ...note, tick: Math.round(line + at), end: Math.round(line + Math.max(end, at + ppq / 8)) };
        });
    });

    // One that lies between two beats is not how loose the rest is.
    const off = offs.sort((a, b) => a - b)[Math.floor(offs.length * 0.95)] ?? 0;
    const placeOf = ({ tick, key }: HeardNote) => `${drums ? key : ''} ${tick - barStart(tb, tick)}`;
    const hard = new Map<string, number[]>();
    for (const note of straight) {
        const key = placeOf(note);
        let list = hard.get(key);
        if (!list) {
            list = [];
            hard.set(key, list);
        }
        list.push(note.vel);
    }
    const evenly = (note: HeardNote) => {
        const usual = mean(hard.get(placeOf(note))!);
        const vel = Math.round((Math.abs(note.vel - usual) <= EVEN ? usual : note.vel) / 5) * 5;
        return Math.abs(vel - PLAIN) <= EVEN / 2 ? PLAIN : Math.max(1, Math.min(127, vel));
    };
    return { notes: [...straight.map((note) => ({ ...note, vel: evenly(note) })), ...written].sort((a, b) => a.tick - b.tick), off, ...(swing ? { swing } : {}) };
}

/** The bars somebody wrote anew into a part that is played, which lie on their beats to the tick: they are read as they are, and say nothing of the hand. */
function apart(tb: Timebase, notes: readonly HeardNote[]): { exact: HeardNote[]; voice: HeardNote[] } {
    // One just before a line is the first of the next bar, struck early.
    const barOf = ({ tick }: HeardNote) => barStart(tb, tick + tb.ppq / 16);
    const played = new Set(notes.filter((note) => { const at = note.tick - barOf(note); return at < 0 || asWritten(at, tb.ppq) !== at; }).map(barOf));
    return { exact: notes.filter((note) => !played.has(barOf(note))), voice: notes.filter((note) => played.has(barOf(note))) };
}

/** How the second of each two steps lies late, eighths or sixteenths, where the notes lie on the beat once that is taken out. */
function swingOf(places: readonly number[], ppq: number): { share: number; step: number } | null {
    const beside = (row: readonly number[]) => mean(row.map((at) => Math.min(away(at, ppq / 4), away(at, ppq / 3))));
    for (const step of [ppq / 2, ppq / 4]) {
        const seconds = places.map((at) => (at % (step * 2)) / (step * 2)).filter((part) => part > 0.4 && part < 0.75).sort((a, b) => a - b);
        // Most of them lie together, and a triplet between them does not count.
        const together = seconds.filter((part) => Math.abs(part - seconds[Math.floor(seconds.length / 2)]!) < 0.04);
        if (together.length < 4 || together.length < seconds.length / 2) continue;
        const share = Math.round(mean(together) * 100) / 100;
        if (share < 0.54 || share > 0.72) continue;
        if (beside(places.map((at) => unswung(at, step, share))) < beside(places) / 2) return { share, step };
    }
    return null;
}
