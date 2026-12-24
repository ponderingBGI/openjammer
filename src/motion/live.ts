/**
 * The one clock of what moves with the sound: cables, playheads, meters, dials, the
 * strings of an instrument. A hand that drags something has its own frames (`spring.ts`).
 *
 * A picture of the window costs the same however little moved in it, and more with every
 * card: all of them are put together anew, and WebKit does so for a frame that was asked
 * for and changed nothing. So what moves with the sound shares its pictures, there are
 * no more of them than are seen, and a timer waits for the next one, not a frame.
 */

import { FIRST_STEP } from './spring';

/** Milliseconds between two pictures: 60 a second, on a faster screen too. */
const OFTEN = 1000 / 60;
/** With many cards there are half as many: the computer has a song to play. */
const CROWDED = 1000 / 30;
/** How many cards are many. */
export const MANY_CARDS = 40;

/** This much before its time a frame is asked for, not a timer. */
const SOON = 20;
/** A frame this much too early is taken for the one that was waited for. */
const EARLY = 4;

interface Waiting { call: (now: number) => void; due: number }

const waiting = new Set<Waiting>();
let between = OFTEN;
let last = -Infinity;
let frame: number | null = null;
let timer: ReturnType<typeof setTimeout> | null = null;
/** When the timer that runs is done. */
let timed = Infinity;

/** How many cards there are to put together for each picture. */
export function liveAmong(cards: number): void {
    between = cards > MANY_CARDS ? CROWDED : OFTEN;
}

function next(): number {
    let due = Infinity;
    for (const one of waiting) due = Math.min(due, one.due);
    // A clock that was set back holds nothing up.
    if (last > performance.now()) last = -Infinity;
    return Math.max(due, last + between);
}

function arm(): void {
    if (frame !== null) return;
    const due = next();
    if (due === Infinity) return;
    const wait = due - performance.now();
    if (wait <= SOON) {
        if (timer !== null) clearTimeout(timer);
        timer = null;
        timed = Infinity;
        frame = requestAnimationFrame(run);
    } else if (due < timed - 1) {
        if (timer !== null) clearTimeout(timer);
        timed = due;
        timer = setTimeout(() => {
            timer = null;
            timed = Infinity;
            arm();
        }, wait - SOON / 2);
    }
}

function run(now: number): void {
    frame = null;
    const at = performance.now();
    if (at >= next() - EARLY) {
        last = at;
        for (const one of [...waiting]) {
            // One of the others may have called it off.
            if (one.due - EARLY > at || !waiting.delete(one)) continue;
            one.call(now);
        }
    }
    arm();
}

/** Call `call` with the next picture that comes `after` milliseconds from now or later. Returns how to call it off. */
export function nextLive(call: (now: number) => void, after = 0): () => void {
    const one: Waiting = { call, due: performance.now() + after };
    waiting.add(one);
    arm();
    return () => {
        if (!waiting.delete(one) || waiting.size) return;
        if (frame !== null) cancelAnimationFrame(frame);
        if (timer !== null) clearTimeout(timer);
        frame = timer = null;
        timed = Infinity;
    };
}

/** Call `draw` with the seconds since the last time, with each picture, until it says it is done. Returns how to stop it. */
export function everyLive(draw: (seconds: number) => boolean): () => void {
    let before = performance.now();
    let longest = FIRST_STEP;
    let stop = nextLive(function again(now) {
        const seconds = Math.min(longest, Math.max(0, now - before) / 1000);
        before = now;
        longest = Infinity;
        if (!draw(seconds)) stop = nextLive(again);
    });
    return () => stop();
}
