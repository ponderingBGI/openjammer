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

/** Whether the cards are seen too small to show what moves in them, and what waits there until they are near again. */
let cardsRest = false;
const resting = new Set<() => void>();

export function restCards(rest: boolean): void {
    if (rest === cardsRest) return;
    cardsRest = rest;
    if (rest) return;
    const all = [...resting];
    resting.clear();
    for (const goOn of all) goOn();
}

/**
 * {@link everyLive} for what is drawn in a card: it rests while the cards do. The first
 * step after that is as long as it rested, so what was struck meanwhile has died away.
 */
export function everyLiveInCard(draw: Draw): () => void {
    let stop = () => {};
    let since = 0;
    const rest = () => {
        since = performance.now();
        resting.add(go);
    };
    const go = () => {
        let rested = since && (performance.now() - since) / 1000;
        stop = everyLive((seconds) => {
            const said = draw(seconds + rested);
            rested = 0;
            if (said === true || !cardsRest) return said;
            rest();
            return true;
        });
    };
    if (cardsRest) rest();
    else go();
    return () => {
        resting.delete(go);
        stop();
    };
}

/** Says whether it is done, or in how many milliseconds something will have moved. */
type Draw = (seconds: number) => boolean | number;

/** Call `draw` with the seconds since the last time, with each picture, until it says it is done. Returns how to stop it. */
export function everyLive(draw: Draw): () => void {
    let before = performance.now();
    let longest = FIRST_STEP;
    let stop = nextLive(function again(now) {
        const seconds = Math.min(longest, Math.max(0, now - before) / 1000);
        before = now;
        longest = Infinity;
        const said = draw(seconds);
        if (said !== true) stop = nextLive(again, said || 0);
    });
    return () => stop();
}
