/**
 * What the card of `audio.player` works out: where the song is, where its
 * bars are, and what a hand does to them. Seconds are the song's own, and
 * beats are counted from its first downbeat. No page and no engine here.
 */

import { barOf, barsOn, type Timebase } from '../song/time';

/** Columns of the wave in a second, as the engine says them (`wave`), and pixels in a second: at two device pixels each, a column is one. */
export const COLUMNS = 150;
export const PIXELS = 75;
/** Beats in a bar of a song, and in a phrase. */
export const BAR = 4;
const PHRASE_BARS = 8;
/** A position this near before a line, in ticks, is on it. */
const ON_IT = 0.01;

/** The tempo of a song and the second its first bar begins, 0 BPM when no beat is known. */
export interface Grid {
    bpm: number;
    first: number;
}

export const beatAt = ({ bpm, first }: Grid, seconds: number) => ((seconds - first) * bpm) / 60;
export const timeOf = ({ bpm, first }: Grid, beat: number) => first + (beat * 60) / bpm;

/** The song's bars before this move the whole grid; those after it stretch it. */
const HELD_BARS = 4;
const [SLOWEST, FASTEST] = [40, 300];
const round = (value: number, digits: number) => Number(value.toFixed(digits));

/**
 * A bar line pulled to another second. In the first bars the whole grid comes
 * along: the beat was right and lay beside the music. Later the first downbeat
 * stays, and the bars between them grow or shrink: the tempo was off.
 */
export function pulled(grid: Grid, bar: number, to: number): Grid {
    if (bar < HELD_BARS) {
        const long = (60 * BAR) / grid.bpm;
        const first = grid.first + to - timeOf(grid, bar * BAR);
        return { bpm: grid.bpm, first: round(first < 0 ? first + long * Math.ceil(-first / long) : first, 4) };
    }
    const bpm = (60 * bar * BAR) / Math.max(1e-3, to - grid.first);
    return { bpm: round(Math.min(FASTEST, Math.max(SLOWEST, bpm)), 3), first: grid.first };
}

/** The bar whose line is within `reach` seconds of a place, or null. */
export function barNear(grid: Grid, seconds: number, reach: number, length: number): number | null {
    if (!(grid.bpm > 0)) return null;
    const bar = Math.round(beatAt(grid, seconds) / BAR);
    const at = timeOf(grid, bar * BAR);
    return at >= 0 && at <= length && Math.abs(at - seconds) <= reach ? bar : null;
}

/** Whether a column begins a hit, and how hard: how much louder it is than what came right before it. */
function rise(bands: Uint8Array, column: number): number {
    const loud = (at: number) => (at < 0 ? 0 : 2 * bands[3 * at]! + bands[3 * at + 1]! + bands[3 * at + 2]!);
    return loud(column) - Math.max(loud(column - 1), loud(column - 2), loud(column - 3));
}

/** The nearest strong hit to a place, within `reach` seconds, or the place itself. */
export function hitNear(bands: Uint8Array, seconds: number, reach: number): number {
    const [from, to] = [Math.max(0, Math.floor((seconds - reach) * COLUMNS)), Math.min(bands.length / 3 - 1, Math.ceil((seconds + reach) * COLUMNS))];
    let [best, at] = [120, -1];
    for (let column = from; column <= to; column++) {
        const by = rise(bands, column);
        if (by > best) [best, at] = [by, column];
    }
    // It began somewhere in the column, or with the file.
    return at < 0 ? seconds : at === 0 ? 0 : (at + 0.5) / COLUMNS;
}

/** The lines a start may wait for, in beats: `start` is its choice (now, beat, bar, phrase). */
export const lineBeats = (start: number, perBar: number) => [0, 1, perBar, perBar * PHRASE_BARS][Math.round(start)] ?? 0;

/** How far the ring of a start that waits is closed, from 0 to 1: full as its line comes, or with the end of the loop the transport is in, where that comes first. */
export function closed(position: number, beats: number, loop?: { from: number; to: number }): number {
    if (!(beats > 0)) return 0;
    const along = (position / beats) % 1;
    const share = along < 0 ? along + 1 : along;
    if (!loop || position < loop.from || position >= loop.to) return share;
    return Math.max(share, 1 - (loop.to - position) / beats);
}

/** The first beat of the phrase a transport is in: the song and the beat begin there together. */
export const phraseBegins = (position: number, perBar: number) => Math.floor(position / (perBar * PHRASE_BARS) + 1e-6) * perBar * PHRASE_BARS;

/**
 * The line that what comes next waits for: where the part of the song it is in
 * ends, or its next phrase before that. A phrase is counted from where its part
 * begins. With `now` it is the next bar line. All in ticks.
 */
export function nextLine(position: number, tb: Timebase, parts: readonly { from: number; to: number }[], now = false): number {
    const inside = parts.filter(({ from, to }) => from <= position && position < to);
    const from = Math.max(0, ...inside.map((part) => part.from));
    const long = now ? 1 : PHRASE_BARS;
    let bars = Math.floor(Math.max(0, barOf(tb, position) - barOf(tb, from) - 1) / long) * long;
    while (barsOn(tb, from, bars) <= position + ON_IT) bars += long;
    return Math.min(barsOn(tb, from, bars), ...inside.map((part) => part.to));
}

/** Whether a sound is a loop: as long as a whole number of beats, a bar of them at least. */
export function isLoop(seconds: number, bpm: number): boolean {
    const beats = (seconds * bpm) / 60;
    return beats >= BAR - 0.01 && Math.abs(beats - Math.round(beats)) < 0.02;
}

/**
 * Where the song is between two words of the engine, which come 30 times a
 * second at most and late. It goes on by itself; what it was wrong by is taken
 * back over a few frames, so nothing jumps but what jumped.
 */
export class Playhead {
    at = 0;
    private off = 0;
    private said = NaN;

    /** The engine says where the song is. */
    hear(seconds: number): void {
        if (seconds === this.said) return;
        this.said = seconds;
        const off = seconds - this.at;
        if (Math.abs(off) > JUMP) [this.at, this.off] = [seconds, 0];
        else this.off = off;
    }

    /** `seconds` later, with the song at `pace` seconds a second, going round `loop` when there is one. */
    go(seconds: number, pace: number, loop: { from: number; to: number } | null): number {
        const mend = this.off * Math.min(1, seconds * 6);
        this.off -= mend;
        this.at += seconds * pace + mend;
        if (loop && this.at >= loop.to && loop.to > loop.from) this.at -= loop.to - loop.from;
        return this.at;
    }

    /** Move there over a few frames, however far it is. */
    ease(seconds: number): void {
        [this.off, this.said] = [seconds - this.at, NaN];
    }

    /** Whether it is where it should be. */
    get still(): boolean {
        return Math.abs(this.off) < 0.002;
    }

    put(seconds: number): void {
        [this.at, this.off, this.said] = [seconds, 0, NaN];
    }
}
/** So far off, in seconds, it was moved and is there at once. */
const JUMP = 0.12;

/** A tempo as it is read: the whole beats, and tenths where it is not whole. */
export function tempoText(bpm: number): { whole: string; tenths: string } {
    const tenths = Math.round(bpm * 10);
    return { whole: String(Math.floor(tenths / 10)), tenths: tenths % 10 ? `.${tenths % 10}` : '' };
}

/** The words of a song's file, without its ending. The patch's name for it has other marks where a space was. */
export function songWords(file: string): string {
    const stem = file.replace(/\.[A-Za-z0-9]{2,5}$/, '');
    return (/[\s_]/.test(stem) ? stem.replace(/_+/g, ' ') : stem.replace(/---/g, ' - ').replace(/(?<! )-(?! )/g, ' ')).trim();
}

/** What a song is called: its title, as on the shelf, without who made it. */
export function songName(file: string): string {
    const words = songWords(file);
    const [artist = '', title, more] = words.split(/\s+[-–]\s+/);
    return (title && more === undefined && /\p{L}/u.test(artist) ? title : words) || 'Song';
}
